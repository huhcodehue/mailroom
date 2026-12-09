import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import { config } from './config.js';
import './db.js';
import { authRouter } from './auth.js';
import { api } from './routes.js';
import { startWorkers } from './workers.js';

const app = express();
app.set('trust proxy', config.trustProxy);
app.use(helmet({ contentSecurityPolicy: config.serveFrontend ? false : undefined }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use('/api', (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
app.use('/api', authRouter);
app.use('/api', api);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

if (config.serveFrontend) app.use(express.static(config.publicDir));

app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  console.error(err);
  res.status(500).json({ error: 'Server error' });
});

app.listen(config.port, config.host, () => {
  console.log(`Mailroom API listening on ${config.host}:${config.port} for @${config.domain}`);
  startWorkers();
});
