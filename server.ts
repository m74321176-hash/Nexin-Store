import express from 'express';
import path from 'path';
import type {Request, Response} from 'express';

const app = express();
const port = Number(process.env.PORT) || 3000;
const distDir = path.resolve(import.meta.dirname, 'dist');

app.use(express.static(distDir));

app.use((_req: Request, res: Response) => {
  res.sendFile(path.join(distDir, 'index.html'));
});

app.listen(port, '0.0.0.0', () => {
  console.log(`Nexin-Store server listening on http://0.0.0.0:${port}`);
});
