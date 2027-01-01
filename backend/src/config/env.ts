import dotenv from 'dotenv';
import path from 'path';
import { z } from 'zod';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), '../.env') });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z
    .string()
    .min(1)
    .default('postgresql://postgres:postgres@localhost:5432/agent_platform'),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  JWT_SECRET: z
    .string()
    .min(16)
    .default('dev-only-jwt-secret-change-me-in-production-32-chars'),
  JWT_EXPIRES_IN: z.string().default('7d'),
  ENCRYPTION_KEY: z
    .string()
    .min(16)
    .default('dev-only-encryption-key-32-bytes-long!'),
  OPENAI_API_KEY: z.string().optional().default(''),
  LLM_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
  LLM_DEFAULT_MODEL: z.string().default('gpt-4o-mini'),
  WHATSAPP_VERIFY_TOKEN: z.string().default('dev-whatsapp-verify-token'),
  WHATSAPP_APP_SECRET: z.string().optional().default(''),
  WHATSAPP_GRAPH_API_VERSION: z.string().default('v21.0'),
  ALLOW_UNSIGNED_LOCAL_WEBHOOKS: z
    .string()
    .optional()
    .default('true')
    .transform((v) => v === 'true' || v === '1'),
  GOOGLE_CLIENT_ID: z.string().optional().default(''),
  GOOGLE_CLIENT_SECRET: z.string().optional().default(''),
  GOOGLE_REDIRECT_URI: z
    .string()
    .default('http://localhost:4000/api/integrations/google/callback'),
});

export const env = envSchema.parse(process.env);
