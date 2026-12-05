import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  WEB_ORIGIN: z.string().default('http://localhost:3000'),
  DATABASE_URL: z.string().optional(),
  ME_NETWORK: z.enum(['testnet', 'mainnet']).default('testnet'),
  ME_HUB_CHAIN_ID: z.string().default('mechain_400-1'),
  ME_HUB_RPC: z.string().default('https://beta-hub-26657.explorer-testnet.me'),
  ME_HUB_REST: z.string().default('https://beta-hub-1317.explorer-testnet.me'),
  ME_EVM_RPC_URL: z.string().default('http://118.175.0.249:8545'),
  ME_EVM_CHAIN_ID: z.coerce.number().int().positive().default(400),
  ME_ID_MODE: z.enum(['sdk', 'demo']).default('sdk'),
  SESSION_SECRET: z.string().min(16).default('dev-session-secret-change-me-32chars'),
  QUEUE_HMAC_SECRET: z.string().min(16).default('dev-queue-secret-change-me-32chars'),
  QR_HMAC_SECRET: z.string().min(16).default('dev-qr-secret-change-me-32chars'),
  PARTICIPANT_HMAC_SECRET: z.string().min(16).default('dev-part-secret-change-me-32chars'),
  PARTICIPANT_KEY_VERSION: z.coerce.number().int().positive().default(1),
  ATTESTER_PRIVATE_KEY: z.string().optional(),
  ATTESTER_KEY_ID: z.string().default('attester-v1'),
});

export type ApiConfig = z.infer<typeof envSchema>;

export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  return envSchema.parse(env);
}
