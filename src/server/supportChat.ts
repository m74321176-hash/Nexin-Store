import type {Express, NextFunction, Request, Response} from 'express';
import type http from 'http';
import type {Pool, PoolClient} from 'pg';
import {WebSocket, WebSocketServer} from 'ws';
import type {
  AdminSupportConversationDetail,
  AdminSupportConversationSummary,
  SupportConversation,
  SupportMessage,
} from '../types.ts';

export interface SupportAuthenticatedUser {
  id: number;
  username: string;
  email: string;
  phone: string;
  balanceSyp: number;
  isAdmin: boolean;
  createdAt: string;
}

export interface SupportAuthedRequest extends Request {
  user?: SupportAuthenticatedUser;
  tokenHash?: string;
  adminTokenHash?: string;
}

export interface SupportChatServerDeps {
  getDb: () => Promise<Pool>;
  withTransaction: <T>(fn: (client: PoolClient) => Promise<T>) => Promise<T>;
  requireAuth: (
    req: SupportAuthedRequest,
    res: Response,
    next: NextFunction,
  ) => Promise<void> | void;
  requireAdminAuth: (
    req: SupportAuthedRequest,
    res: Response,
    next: NextFunction,
  ) => Promise<void> | void;
  hasValidCookieMutationOrigin: (req: Request) => boolean;
  extractAccessTokenFromUpgrade: (req: http.IncomingMessage) => string | null;
  extractAdminTokenFromUpgrade: (req: http.IncomingMessage) => string | null;
  verifyUserAccessToken: (rawToken: string) => Promise<SupportAuthenticatedUser | null>;
  verifyAdminPinToken: (
    rawAdminToken: string,
    user: SupportAuthenticatedUser,
  ) => Promise<boolean>;
  isMaintenanceEnabled?: () => Promise<boolean>;
}

interface AuthedWsClient {
  ws: WebSocket;
  role: 'user' | 'admin';
  user: SupportAuthenticatedUser;
  viewingEndedConversationId: number | null;
}

const MAX_SUPPORT_MESSAGE_LENGTH = 2000;

function mapSupportMessageRow(row: Record<string, unknown>): SupportMessage {
  return {
    id: Number(row.id),
    conversationId: Number(row.conversation_id),
    senderRole: row.sender_role === 'admin' ? 'admin' : 'user',
    body: String(row.body ?? ''),
    createdAt: new Date(String(row.created_at)).toISOString(),
  };
}

function mapSupportConversationRow(
  row: Record<string, unknown>,
  messages: SupportMessage[] = [],
): SupportConversation {
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    status: row.status === 'ended' ? 'ended' : 'active',
    endedAt: row.ended_at ? new Date(String(row.ended_at)).toISOString() : null,
    endedSeenAt: row.ended_seen_at
      ? new Date(String(row.ended_seen_at)).toISOString()
      : null,
    lastMessageAt: new Date(String(row.last_message_at)).toISOString(),
    createdAt: new Date(String(row.created_at)).toISOString(),
    updatedAt: new Date(String(row.updated_at)).toISOString(),
    messages,
  };
}

function mapAdminConversationSummaryRow(
  row: Record<string, unknown>,
): AdminSupportConversationSummary {
  const lastRole =
    row.last_message_sender_role === 'admin'
      ? 'admin'
      : row.last_message_sender_role === 'user'
        ? 'user'
        : null;
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    username: String(row.username ?? ''),
    userEmail: String(row.user_email ?? ''),
    status: row.status === 'ended' ? 'ended' : 'active',
    endedAt: row.ended_at ? new Date(String(row.ended_at)).toISOString() : null,
    endedSeenAt: row.ended_seen_at
      ? new Date(String(row.ended_seen_at)).toISOString()
      : null,
    lastMessageAt: new Date(String(row.last_message_at)).toISOString(),
    createdAt: new Date(String(row.created_at)).toISOString(),
    updatedAt: new Date(String(row.updated_at)).toISOString(),
    lastMessageBody: String(row.last_message_body ?? ''),
    lastMessageSenderRole: lastRole,
    messagesCount: Number(row.messages_count ?? 0),
  };
}

export class SupportChatHub {
  private readonly userSockets = new Map<number, Set<AuthedWsClient>>();
  private readonly adminSockets = new Set<AuthedWsClient>();
  private readonly deps: SupportChatServerDeps;

  constructor(deps: SupportChatServerDeps) {
    this.deps = deps;
  }

  private sendJson(ws: WebSocket, payload: unknown): void {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(payload));
      } catch {
        // Ignore transient send errors on closing sockets
      }
    }
  }

  broadcastToUser(userId: number, payload: unknown): void {
    const sockets = this.userSockets.get(userId);
    if (!sockets) return;
    for (const client of sockets) {
      this.sendJson(client.ws, payload);
    }
  }

  broadcastToAdmins(payload: unknown): void {
    for (const client of this.adminSockets) {
      this.sendJson(client.ws, payload);
    }
  }

  markUserViewingEnded(userId: number, conversationId: number): void {
    const sockets = this.userSockets.get(userId);
    if (!sockets) return;
    for (const client of sockets) {
      client.viewingEndedConversationId = conversationId;
    }
  }

  clearUserViewingEnded(userId: number, conversationId?: number): void {
    const sockets = this.userSockets.get(userId);
    if (!sockets) return;
    for (const client of sockets) {
      if (
        conversationId === undefined ||
        client.viewingEndedConversationId === conversationId
      ) {
        client.viewingEndedConversationId = null;
      }
    }
  }

  closeNonAdminUsersForMaintenance(): void {
    for (const sockets of this.userSockets.values()) {
      for (const client of sockets) {
        if (!client.user.isAdmin && client.ws.readyState === WebSocket.OPEN) {
          client.ws.close(4503, 'Maintenance mode');
        }
      }
    }
  }

  private isValidUpgradeOrigin(req: http.IncomingMessage): boolean {
    const originHeader = String(req.headers.origin ?? '').trim();
    if (!originHeader) return true;
    const expectedHost = String(
      req.headers['x-forwarded-host'] ?? req.headers.host ?? '',
    )
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (!expectedHost) return false;
    try {
      return new URL(originHeader).host.toLowerCase() === expectedHost;
    } catch {
      return false;
    }
  }

  attachToServer(httpServer: http.Server): WebSocketServer {
    const wss = new WebSocketServer({
      noServer: true,
      maxPayload: 32 * 1024,
    });

    const heartbeat = setInterval(() => {
      for (const sockets of this.userSockets.values()) {
        for (const client of sockets) {
          if (client.ws.readyState === WebSocket.OPEN) {
            client.ws.ping();
          }
        }
      }
      for (const client of this.adminSockets) {
        if (client.ws.readyState === WebSocket.OPEN) {
          client.ws.ping();
        }
      }
    }, 25_000);
    if (typeof heartbeat.unref === 'function') {
      heartbeat.unref();
    }

    httpServer.on('upgrade', (req, socket, head) => {
      let pathname = '';
      try {
        pathname = new URL(req.url || '/', 'http://localhost').pathname;
      } catch {
        socket.destroy();
        return;
      }

      if (pathname !== '/ws/support') {
        return;
      }

      if (!this.isValidUpgradeOrigin(req)) {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    });

    wss.on('connection', (ws: WebSocket, req: http.IncomingMessage) => {
      let authedClient: AuthedWsClient | null = null;
      const cookieAccessToken = this.deps.extractAccessTokenFromUpgrade(req);
      const cookieAdminToken = this.deps.extractAdminTokenFromUpgrade(req);

      const authTimeout = setTimeout(() => {
        if (!authedClient && ws.readyState === WebSocket.OPEN) {
          ws.close(4401, 'Authentication timeout');
        }
      }, 10_000);

      const cleanupClient = async () => {
        clearTimeout(authTimeout);
        if (!authedClient) return;
        const current = authedClient;
        authedClient = null;

        if (current.role === 'admin') {
          this.adminSockets.delete(current);
          return;
        }

        const set = this.userSockets.get(current.user.id);
        if (set) {
          set.delete(current);
          if (set.size === 0) {
            this.userSockets.delete(current.user.id);
          }
        }

        const endedConvId = current.viewingEndedConversationId;
        if (endedConvId !== null) {
          const remainingForUser = this.userSockets.get(current.user.id);
          const stillViewingElsewhere = Boolean(
            remainingForUser &&
              Array.from(remainingForUser).some(
                (other) => other.viewingEndedConversationId === endedConvId,
              ),
          );
          if (!stillViewingElsewhere) {
            try {
              const db = await this.deps.getDb();
              const delRes = await db.query(
                `
                DELETE FROM support_conversations
                WHERE id = $1
                  AND user_id = $2
                  AND status = 'ended'
                  AND ended_seen_at IS NOT NULL
                RETURNING id
                `,
                [endedConvId, current.user.id],
              );
              if (delRes.rows.length > 0) {
                this.broadcastToAdmins({
                  type: 'support:deleted',
                  conversationId: endedConvId,
                  userId: current.user.id,
                });
              }
            } catch {
              // Ignore cleanup errors on socket teardown
            }
          }
        }
      };

      ws.on('close', () => {
        void cleanupClient();
      });

      ws.on('error', () => {
        void cleanupClient();
      });

      let frameWindowStart = Date.now();
      let frameCount = 0;

      ws.on('message', (rawData) => {
        const nowMs = Date.now();
        if (nowMs - frameWindowStart >= 10_000) {
          frameWindowStart = nowMs;
          frameCount = 0;
        }
        frameCount += 1;
        if (frameCount > 30) {
          ws.close(4429, 'Rate limit exceeded');
          return;
        }

        void (async () => {
          let parsed: Record<string, unknown>;
          try {
            const text =
              typeof rawData === 'string'
                ? rawData
                : Buffer.isBuffer(rawData)
                  ? rawData.toString('utf8')
                  : String(rawData);
            const obj = JSON.parse(text) as unknown;
            if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
              return;
            }
            parsed = obj as Record<string, unknown>;
          } catch {
            return;
          }

          const msgType = typeof parsed.type === 'string' ? parsed.type : '';

          if (!authedClient) {
            if (msgType !== 'auth') {
              ws.close(4401, 'Unauthorized');
              return;
            }

            const role = parsed.role === 'admin' ? 'admin' : 'user';
            const frameToken =
              typeof parsed.token === 'string' && parsed.token.trim()
                ? parsed.token.trim()
                : '';
            const rawUserToken =
              frameToken && frameToken !== '__cookie_session__'
                ? frameToken
                : cookieAccessToken || '';

            if (!rawUserToken) {
              ws.close(4401, 'Missing session token');
              return;
            }

            const user = await this.deps.verifyUserAccessToken(rawUserToken);
            if (!user) {
              ws.close(4401, 'Invalid session token');
              return;
            }

            if (role === 'admin') {
              const frameAdminToken =
                typeof parsed.adminToken === 'string' && parsed.adminToken.trim()
                  ? parsed.adminToken.trim()
                  : cookieAdminToken || '';
              if (!frameAdminToken) {
                ws.close(4403, 'Missing admin token');
                return;
              }
              const isAdminOk = await this.deps.verifyAdminPinToken(
                frameAdminToken,
                user,
              );
              if (!isAdminOk) {
                ws.close(4403, 'Forbidden');
                return;
              }

              clearTimeout(authTimeout);
              authedClient = {
                ws,
                role: 'admin',
                user,
                viewingEndedConversationId: null,
              };
              this.adminSockets.add(authedClient);
              this.sendJson(ws, {type: 'auth:ok', role: 'admin'});
              return;
            }

            if (this.deps.isMaintenanceEnabled) {
              const maintenanceActive = await this.deps
                .isMaintenanceEnabled()
                .catch(() => false);
              if (maintenanceActive && !user.isAdmin) {
                ws.close(4503, 'Maintenance mode');
                return;
              }
            }

            clearTimeout(authTimeout);
            authedClient = {
              ws,
              role: 'user',
              user,
              viewingEndedConversationId: null,
            };
            let userSet = this.userSockets.get(user.id);
            if (!userSet) {
              userSet = new Set();
              this.userSockets.set(user.id, userSet);
            }
            userSet.add(authedClient);
            this.sendJson(ws, {type: 'auth:ok', role: 'user'});
            return;
          }

          if (msgType === 'ping') {
            this.sendJson(ws, {type: 'pong'});
            return;
          }

          if (msgType === 'support:viewing_ended' && authedClient.role === 'user') {
            const convId = Number(parsed.conversationId);
            if (Number.isSafeInteger(convId) && convId > 0) {
              authedClient.viewingEndedConversationId = convId;
            }
          }
        })();
      });
    });

    return wss;
  }

  registerRoutes(app: Express): void {
    // User: get current support conversation (marks first view of an ended conversation, deletes previously seen ended ones)
    app.get(
      '/api/support/conversation',
      this.deps.requireAuth,
      async (req: SupportAuthedRequest, res: Response, next: NextFunction) => {
        try {
          const userId = req.user!.id;
          const result = await this.deps.withTransaction(async (client) => {
            const convRes = await client.query(
              `
              SELECT id, user_id, status, ended_at, ended_seen_at, last_message_at, created_at, updated_at
              FROM support_conversations
              WHERE user_id = $1
              ORDER BY updated_at DESC, id DESC
              LIMIT 1
              FOR UPDATE
              `,
              [userId],
            );

            if (convRes.rows.length === 0) {
              return {conversation: null as SupportConversation | null, deletedId: null as number | null, markedSeenId: null as number | null};
            }

            const convRow = convRes.rows[0];
            const convId = Number(convRow.id);

            if (convRow.status === 'ended') {
              if (convRow.ended_seen_at !== null) {
                await client.query(
                  `DELETE FROM support_conversations WHERE id = $1 AND user_id = $2`,
                  [convId, userId],
                );
                return {conversation: null, deletedId: convId, markedSeenId: null};
              }

              const updatedRes = await client.query(
                `
                UPDATE support_conversations
                SET ended_seen_at = NOW(),
                    updated_at = NOW()
                WHERE id = $1 AND user_id = $2
                RETURNING id, user_id, status, ended_at, ended_seen_at, last_message_at, created_at, updated_at
                `,
                [convId, userId],
              );

              const msgsRes = await client.query(
                `
                SELECT id, conversation_id, sender_role, body, created_at
                FROM support_messages
                WHERE conversation_id = $1
                ORDER BY created_at ASC, id ASC
                `,
                [convId],
              );

              const conversation = mapSupportConversationRow(
                updatedRes.rows[0],
                msgsRes.rows.map(mapSupportMessageRow),
              );
              return {conversation, deletedId: null, markedSeenId: convId};
            }

            const msgsRes = await client.query(
              `
              SELECT id, conversation_id, sender_role, body, created_at
              FROM support_messages
              WHERE conversation_id = $1
              ORDER BY created_at ASC, id ASC
              `,
              [convId],
            );

            return {
              conversation: mapSupportConversationRow(
                convRow,
                msgsRes.rows.map(mapSupportMessageRow),
              ),
              deletedId: null,
              markedSeenId: null,
            };
          });

          if (result.deletedId !== null) {
            this.clearUserViewingEnded(userId, result.deletedId);
            this.broadcastToAdmins({
              type: 'support:deleted',
              conversationId: result.deletedId,
              userId,
            });
          } else if (result.markedSeenId !== null && result.conversation) {
            this.markUserViewingEnded(userId, result.markedSeenId);
            this.broadcastToAdmins({
              type: 'support:ended_seen',
              conversationId: result.markedSeenId,
              userId,
              endedSeenAt: result.conversation.endedSeenAt,
            });
          }

          res.setHeader('Cache-Control', 'no-store');
          res.json({conversation: result.conversation});
        } catch (err) {
          next(err);
        }
      },
    );

    // User: acknowledge seeing an ended conversation live via WebSocket
    app.post(
      '/api/support/conversation/:id/ack-ended',
      this.deps.requireAuth,
      async (req: SupportAuthedRequest, res: Response, next: NextFunction) => {
        try {
          const userId = req.user!.id;
          const convId = Number(req.params.id);
          if (!Number.isSafeInteger(convId) || convId <= 0) {
            res.status(400).json({error: 'معرّف المحادثة غير صالح'});
            return;
          }

          const db = await this.deps.getDb();
          const updateRes = await db.query(
            `
            UPDATE support_conversations
            SET ended_seen_at = COALESCE(ended_seen_at, NOW()),
                updated_at = NOW()
            WHERE id = $1 AND user_id = $2 AND status = 'ended'
            RETURNING id, ended_seen_at
            `,
            [convId, userId],
          );

          if (updateRes.rows.length > 0) {
            this.markUserViewingEnded(userId, convId);
            this.broadcastToAdmins({
              type: 'support:ended_seen',
              conversationId: convId,
              userId,
              endedSeenAt: new Date(
                String(updateRes.rows[0].ended_seen_at),
              ).toISOString(),
            });
          }

          res.json({ok: true});
        } catch (err) {
          next(err);
        }
      },
    );

    // User: send a message (creates a fresh active conversation if none exists)
    app.post(
      '/api/support/messages',
      this.deps.requireAuth,
      async (req: SupportAuthedRequest, res: Response, next: NextFunction) => {
        try {
          const userId = req.user!.id;
          const rawBody =
            typeof req.body?.body === 'string' ? req.body.body.trim() : '';

          if (!rawBody) {
            res.status(400).json({error: 'يرجى كتابة نص الرسالة'});
            return;
          }
          if (rawBody.length > MAX_SUPPORT_MESSAGE_LENGTH) {
            res.status(400).json({
              error: `الرسالة طويلة جداً (الحد الأقصى ${MAX_SUPPORT_MESSAGE_LENGTH} حرف)`,
            });
            return;
          }

          const outcome = await this.deps.withTransaction(async (client) => {
            const existingRes = await client.query(
              `
              SELECT id, user_id, status, ended_at, ended_seen_at, last_message_at, created_at, updated_at
              FROM support_conversations
              WHERE user_id = $1
              ORDER BY updated_at DESC, id DESC
              LIMIT 1
              FOR UPDATE
              `,
              [userId],
            );

            let convRow: Record<string, unknown> | null = null;
            let deletedEndedId: number | null = null;
            let isNewConversation = false;

            if (existingRes.rows.length > 0) {
              const row = existingRes.rows[0];
              if (row.status === 'ended') {
                if (row.ended_seen_at === null) {
                  await client.query(
                    `UPDATE support_conversations SET ended_seen_at = NOW(), updated_at = NOW() WHERE id = $1`,
                    [row.id],
                  );
                  return {
                    status: 'ended_unseen' as const,
                    endedConversationId: Number(row.id),
                  };
                }
                deletedEndedId = Number(row.id);
                await client.query(
                  `DELETE FROM support_conversations WHERE id = $1 AND user_id = $2`,
                  [deletedEndedId, userId],
                );
              } else {
                convRow = row;
              }
            }

            if (!convRow) {
              const createdRes = await client.query(
                `
                INSERT INTO support_conversations (user_id, status, last_message_at, created_at, updated_at)
                VALUES ($1, 'active', NOW(), NOW(), NOW())
                RETURNING id, user_id, status, ended_at, ended_seen_at, last_message_at, created_at, updated_at
                `,
                [userId],
              );
              convRow = createdRes.rows[0] ?? null;
              isNewConversation = true;
            }

            if (!convRow) {
              throw new Error('Failed to create support conversation');
            }

            const convId = Number(convRow.id);
            const msgRes = await client.query(
              `
              INSERT INTO support_messages (conversation_id, sender_role, sender_id, body, created_at)
              VALUES ($1, 'user', $2, $3, NOW())
              RETURNING id, conversation_id, sender_role, body, created_at
              `,
              [convId, userId, rawBody],
            );

            const updatedConvRes = await client.query(
              `
              UPDATE support_conversations
              SET last_message_at = NOW(), updated_at = NOW()
              WHERE id = $1
              RETURNING id, user_id, status, ended_at, ended_seen_at, last_message_at, created_at, updated_at
              `,
              [convId],
            );

            const msgsRes = await client.query(
              `
              SELECT id, conversation_id, sender_role, body, created_at
              FROM support_messages
              WHERE conversation_id = $1
              ORDER BY created_at ASC, id ASC
              `,
              [convId],
            );

            const countRow = msgsRes.rows.length;
            const message = mapSupportMessageRow(msgRes.rows[0]);
            const conversation = mapSupportConversationRow(
              updatedConvRes.rows[0],
              msgsRes.rows.map(mapSupportMessageRow),
            );

            return {
              status: 'ok' as const,
              deletedEndedId,
              isNewConversation,
              messagesCount: countRow,
              conversation,
              message,
            };
          });

          if (outcome.status === 'ended_unseen') {
            this.markUserViewingEnded(userId, outcome.endedConversationId);
            res.status(409).json({
              error: 'هذه المحادثة منتهية، انتقل إلى محادثة جديدة',
            });
            return;
          }

          if (outcome.deletedEndedId !== null) {
            this.clearUserViewingEnded(userId, outcome.deletedEndedId);
            this.broadcastToAdmins({
              type: 'support:deleted',
              conversationId: outcome.deletedEndedId,
              userId,
            });
          }

          const adminSummary: AdminSupportConversationSummary = {
            id: outcome.conversation.id,
            userId,
            username: req.user!.username,
            userEmail: req.user!.email,
            status: outcome.conversation.status,
            endedAt: outcome.conversation.endedAt,
            endedSeenAt: outcome.conversation.endedSeenAt,
            lastMessageAt: outcome.conversation.lastMessageAt,
            createdAt: outcome.conversation.createdAt,
            updatedAt: outcome.conversation.updatedAt,
            lastMessageBody: outcome.message.body,
            lastMessageSenderRole: 'user',
            messagesCount: outcome.messagesCount,
          };

          this.broadcastToUser(userId, {
            type: 'support:message',
            conversationId: outcome.conversation.id,
            message: outcome.message,
            conversation: outcome.conversation,
          });
          this.broadcastToAdmins({
            type: 'support:message',
            conversationId: outcome.conversation.id,
            message: outcome.message,
            summary: adminSummary,
            isNewConversation: outcome.isNewConversation,
          });

          res.status(201).json({
            conversation: outcome.conversation,
            message: outcome.message,
          });
        } catch (err) {
          next(err);
        }
      },
    );

    const handleCleanupEndedConversation = async (
      req: SupportAuthedRequest,
      res: Response,
      next: NextFunction,
    ) => {
      try {
        const userId = req.user!.id;
        const convId = Number(req.params.id);
        if (!Number.isSafeInteger(convId) || convId <= 0) {
          res.status(400).json({error: 'معرّف المحادثة غير صالح'});
          return;
        }

        const db = await this.deps.getDb();
        const delRes = await db.query(
          `
          DELETE FROM support_conversations
          WHERE id = $1 AND user_id = $2 AND status = 'ended'
          RETURNING id
          `,
          [convId, userId],
        );

        const deleted = delRes.rows.length > 0;
        if (deleted) {
          this.clearUserViewingEnded(userId, convId);
          this.broadcastToUser(userId, {
            type: 'support:deleted',
            conversationId: convId,
            userId,
          });
          this.broadcastToAdmins({
            type: 'support:deleted',
            conversationId: convId,
            userId,
          });
        }

        res.json({ok: true, deleted});
      } catch (err) {
        next(err);
      }
    };

    app.delete(
      '/api/support/conversation/:id',
      this.deps.requireAuth,
      handleCleanupEndedConversation,
    );
    app.post(
      '/api/support/conversation/:id/cleanup-ended',
      this.deps.requireAuth,
      handleCleanupEndedConversation,
    );

    // Admin: list all support conversations
    app.get(
      '/api/admin/support/conversations',
      this.deps.requireAdminAuth,
      async (_req: SupportAuthedRequest, res: Response, next: NextFunction) => {
        try {
          const db = await this.deps.getDb();
          const result = await db.query(
            `
            SELECT
              sc.id,
              sc.user_id,
              sc.status,
              sc.ended_at,
              sc.ended_seen_at,
              sc.last_message_at,
              sc.created_at,
              sc.updated_at,
              u.username,
              u.email AS user_email,
              COALESCE(lm.body, '') AS last_message_body,
              lm.sender_role AS last_message_sender_role,
              COALESCE(mc.cnt, 0) AS messages_count
            FROM support_conversations sc
            JOIN users u ON u.id = sc.user_id
            LEFT JOIN LATERAL (
              SELECT body, sender_role
              FROM support_messages sm
              WHERE sm.conversation_id = sc.id
              ORDER BY sm.created_at DESC, sm.id DESC
              LIMIT 1
            ) lm ON TRUE
            LEFT JOIN LATERAL (
              SELECT COUNT(*)::int AS cnt
              FROM support_messages sm2
              WHERE sm2.conversation_id = sc.id
            ) mc ON TRUE
            ORDER BY
              CASE WHEN sc.status = 'active' THEN 0 ELSE 1 END,
              sc.last_message_at DESC,
              sc.id DESC
            `,
          );

          res.setHeader('Cache-Control', 'no-store');
          res.json({
            conversations: result.rows.map(mapAdminConversationSummaryRow),
          });
        } catch (err) {
          next(err);
        }
      },
    );

    // Admin: get single conversation with messages
    app.get(
      '/api/admin/support/conversations/:id',
      this.deps.requireAdminAuth,
      async (req: SupportAuthedRequest, res: Response, next: NextFunction) => {
        try {
          const convId = Number(req.params.id);
          if (!Number.isSafeInteger(convId) || convId <= 0) {
            res.status(400).json({error: 'معرّف المحادثة غير صالح'});
            return;
          }

          const db = await this.deps.getDb();
          const convRes = await db.query(
            `
            SELECT
              sc.id,
              sc.user_id,
              sc.status,
              sc.ended_at,
              sc.ended_seen_at,
              sc.last_message_at,
              sc.created_at,
              sc.updated_at,
              u.username,
              u.email AS user_email
            FROM support_conversations sc
            JOIN users u ON u.id = sc.user_id
            WHERE sc.id = $1
            LIMIT 1
            `,
            [convId],
          );

          if (convRes.rows.length === 0) {
            res.status(404).json({error: 'المحادثة غير موجودة أو تم حذفها'});
            return;
          }

          const msgsRes = await db.query(
            `
            SELECT id, conversation_id, sender_role, body, created_at
            FROM support_messages
            WHERE conversation_id = $1
            ORDER BY created_at ASC, id ASC
            `,
            [convId],
          );

          const messages = msgsRes.rows.map(mapSupportMessageRow);
          const lastMsg =
            messages.length > 0 ? messages[messages.length - 1] : null;
          const row = convRes.rows[0];
          const conversation: AdminSupportConversationDetail = {
            ...mapAdminConversationSummaryRow({
              ...row,
              last_message_body: lastMsg?.body ?? '',
              last_message_sender_role: lastMsg?.senderRole ?? null,
              messages_count: messages.length,
            }),
            messages,
          };

          res.setHeader('Cache-Control', 'no-store');
          res.json({conversation});
        } catch (err) {
          next(err);
        }
      },
    );

    // Admin: send a support reply
    app.post(
      '/api/admin/support/conversations/:id/messages',
      this.deps.requireAdminAuth,
      async (req: SupportAuthedRequest, res: Response, next: NextFunction) => {
        try {
          const convId = Number(req.params.id);
          if (!Number.isSafeInteger(convId) || convId <= 0) {
            res.status(400).json({error: 'معرّف المحادثة غير صالح'});
            return;
          }

          const rawBody =
            typeof req.body?.body === 'string' ? req.body.body.trim() : '';
          if (!rawBody) {
            res.status(400).json({error: 'يرجى كتابة نص الرد'});
            return;
          }
          if (rawBody.length > MAX_SUPPORT_MESSAGE_LENGTH) {
            res.status(400).json({
              error: `الرسالة طويلة جداً (الحد الأقصى ${MAX_SUPPORT_MESSAGE_LENGTH} حرف)`,
            });
            return;
          }

          const adminUserId = req.user!.id;

          const outcome = await this.deps.withTransaction(async (client) => {
            const convRes = await client.query(
              `
              SELECT sc.id, sc.user_id, sc.status, sc.ended_at, sc.ended_seen_at,
                     sc.last_message_at, sc.created_at, sc.updated_at,
                     u.username, u.email AS user_email
              FROM support_conversations sc
              JOIN users u ON u.id = sc.user_id
              WHERE sc.id = $1
              LIMIT 1
              FOR UPDATE OF sc
              `,
              [convId],
            );

            if (convRes.rows.length === 0) {
              return {status: 'not_found' as const};
            }

            const row = convRes.rows[0];
            if (row.status === 'ended') {
              return {status: 'ended' as const};
            }

            const msgRes = await client.query(
              `
              INSERT INTO support_messages (conversation_id, sender_role, sender_id, body, created_at)
              VALUES ($1, 'admin', $2, $3, NOW())
              RETURNING id, conversation_id, sender_role, body, created_at
              `,
              [convId, adminUserId, rawBody],
            );

            const updatedConvRes = await client.query(
              `
              UPDATE support_conversations
              SET last_message_at = NOW(), updated_at = NOW()
              WHERE id = $1
              RETURNING id, user_id, status, ended_at, ended_seen_at, last_message_at, created_at, updated_at
              `,
              [convId],
            );

            const countRes = await client.query(
              `SELECT COUNT(*)::int AS cnt FROM support_messages WHERE conversation_id = $1`,
              [convId],
            );

            const message = mapSupportMessageRow(msgRes.rows[0]);
            const updatedRow = updatedConvRes.rows[0];
            const summary = mapAdminConversationSummaryRow({
              ...updatedRow,
              username: row.username,
              user_email: row.user_email,
              last_message_body: message.body,
              last_message_sender_role: 'admin',
              messages_count: Number(countRes.rows[0]?.cnt ?? 1),
            });

            return {
              status: 'ok' as const,
              userId: Number(row.user_id),
              message,
              summary,
            };
          });

          if (outcome.status === 'not_found') {
            res.status(404).json({error: 'المحادثة غير موجودة أو تم حذفها'});
            return;
          }

          if (outcome.status === 'ended') {
            res
              .status(409)
              .json({error: 'هذه المحادثة منتهية بالفعل، لا يمكن إرسال رد'});
            return;
          }

          this.broadcastToUser(outcome.userId, {
            type: 'support:message',
            conversationId: convId,
            message: outcome.message,
          });
          this.broadcastToAdmins({
            type: 'support:message',
            conversationId: convId,
            message: outcome.message,
            summary: outcome.summary,
          });

          res.status(201).json({
            message: outcome.message,
            summary: outcome.summary,
          });
        } catch (err) {
          next(err);
        }
      },
    );

    // Admin: end a conversation
    app.post(
      '/api/admin/support/conversations/:id/end',
      this.deps.requireAdminAuth,
      async (req: SupportAuthedRequest, res: Response, next: NextFunction) => {
        try {
          const convId = Number(req.params.id);
          if (!Number.isSafeInteger(convId) || convId <= 0) {
            res.status(400).json({error: 'معرّف المحادثة غير صالح'});
            return;
          }

          const outcome = await this.deps.withTransaction(async (client) => {
            const convRes = await client.query(
              `
              SELECT sc.id, sc.user_id, sc.status, u.username, u.email AS user_email
              FROM support_conversations sc
              JOIN users u ON u.id = sc.user_id
              WHERE sc.id = $1
              LIMIT 1
              FOR UPDATE OF sc
              `,
              [convId],
            );

            if (convRes.rows.length === 0) {
              return {status: 'not_found' as const};
            }

            const row = convRes.rows[0];
            const updatedRes = await client.query(
              `
              UPDATE support_conversations
              SET status = 'ended',
                  ended_at = COALESCE(ended_at, NOW()),
                  updated_at = NOW()
              WHERE id = $1
              RETURNING id, user_id, status, ended_at, ended_seen_at, last_message_at, created_at, updated_at
              `,
              [convId],
            );

            const lmRes = await client.query(
              `
              SELECT body, sender_role
              FROM support_messages
              WHERE conversation_id = $1
              ORDER BY created_at DESC, id DESC
              LIMIT 1
              `,
              [convId],
            );
            const cntRes = await client.query(
              `SELECT COUNT(*)::int AS cnt FROM support_messages WHERE conversation_id = $1`,
              [convId],
            );

            const updated = updatedRes.rows[0];
            const summary = mapAdminConversationSummaryRow({
              ...updated,
              username: row.username,
              user_email: row.user_email,
              last_message_body: lmRes.rows[0]?.body ?? '',
              last_message_sender_role: lmRes.rows[0]?.sender_role ?? null,
              messages_count: Number(cntRes.rows[0]?.cnt ?? 0),
            });

            return {
              status: 'ok' as const,
              userId: Number(row.user_id),
              summary,
            };
          });

          if (outcome.status === 'not_found') {
            res.status(404).json({error: 'المحادثة غير موجودة أو تم حذفها'});
            return;
          }

          this.broadcastToUser(outcome.userId, {
            type: 'support:ended',
            conversationId: convId,
            endedAt: outcome.summary.endedAt,
          });
          this.broadcastToAdmins({
            type: 'support:ended',
            conversationId: convId,
            summary: outcome.summary,
          });

          res.json({
            ok: true,
            summary: outcome.summary,
          });
        } catch (err) {
          next(err);
        }
      },
    );
  }
}
