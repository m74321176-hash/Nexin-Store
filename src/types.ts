export type Theme = 'light' | 'dark';
export type BottomTab = 'home' | 'account' | 'orders' | 'deposit' | 'notifications';
export type AuthMode = 'login' | 'signup' | 'forgot-password';

export interface UserProfile {
  id: number;
  username: string;
  email: string;
  balanceSyp: number;
  createdAt: string;
}

export interface TransactionItem {
  id: number;
  amountSyp: number;
  type: string;
  note: string;
  createdAt: string;
}

export interface OrderItem {
  id: number;
  title: string;
  amountSyp: number;
  status: string;
  createdAt: string;
}

export interface NotificationItem {
  id: number;
  title: string;
  body: string;
  isRead: boolean;
  createdAt: string;
}

export interface AccountSummaryResponse {
  user: UserProfile;
  transactions: TransactionItem[];
  orders: OrderItem[];
  notifications: NotificationItem[];
}

export interface StoreSection {
  id: string;
  name: string;
  title: string;
  order: number;
  status: string;
  productsCount: number;
  availableProductsCount: number;
  unavailableProductsCount: number;
  groupsCount: number;
}

export interface SectionsResponse {
  error: boolean;
  count: number;
  catalogRevision?: number;
  updatedAt?: string;
  sections: StoreSection[];
}
