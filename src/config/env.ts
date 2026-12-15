import dotenv from 'dotenv';

dotenv.config();

function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export const env = {
  port: parseInt(process.env.PORT || '5000', 10),
  host: process.env.HOST || '0.0.0.0',
  nodeEnv: process.env.NODE_ENV || 'development',
  clientUrl: process.env.CLIENT_URL || 'http://localhost:3000',

  // TypeORM's DataSource takes these as discrete fields directly --
  // no need to assemble a connection-string URL ourselves.
  db: {
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '5432', 10),
    user: required('DB_USER'),
    password: required('DB_PASSWORD'),
    name: required('DB_NAME'),
    // Supabase (and most hosted Postgres) requires SSL. Set DB_SSL=true in
    // production; leave it unset locally so your local Postgres keeps working.
    ssl: process.env.DB_SSL === 'true',
  },

  jwtSecret: required('JWT_ACCESS_SECRET'),
  jwtExpiresIn: process.env.JWT_ACCESS_EXPIRES || '1d',

  superAdmin: {
    email: required('SUPER_ADMIN_EMAIL'),
    fullName: process.env.SUPER_ADMIN_FULL_NAME || 'Super Admin',
  },

  smtp: {
    host: process.env.SMTP_HOST || '',
    port: parseInt(process.env.SMTP_PORT || '587', 10),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    fromAddress: process.env.SMTP_FROM || 'no-reply@bcc-disciples.org',
  },

  // Optional. When set, emails are sent through Brevo's HTTPS API instead of
  // SMTP. Needed on hosts (e.g. Render's free tier) that block SMTP ports.
  brevoApiKey: process.env.BREVO_API_KEY || '',

  // Startup switches (see server.ts / data-source.ts). Both default to ON so
  // nothing changes until you decide to turn them off on the host:
  //   DB_SYNC=false   -> don't re-check/alter every table on each start
  //   RUN_SEED=false  -> don't re-run the roles/permissions seed on each start
  // Switching both off makes a Render "wake-up" much faster.
  startup: {
    dbSync: process.env.DB_SYNC !== 'false',
    runSeed: process.env.RUN_SEED !== 'false',
  },

  corsOrigin: process.env.CORS_ORIGIN || process.env.CLIENT_URL || '*',
};