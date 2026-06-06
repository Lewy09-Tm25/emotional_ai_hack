import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import { pinoHttp } from 'pino-http';
import { config } from './config.js';
import { logger } from './logger.js';
import { router } from './routes.js';

const app = express();

app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(
  pinoHttp({
    logger,
    customLogLevel(_req: Request, res: Response, error?: Error) {
      if (res.statusCode >= 500 || error) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
  }),
);

app.use('/api', router);

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const message = error instanceof Error ? error.message : 'Unknown error';
  logger.error({ error }, 'request failed');
  res.status(500).json({ error: message });
});

app.listen(config.PORT, () => {
  logger.info({ port: config.PORT }, 'maya pre-triage api listening');
});
