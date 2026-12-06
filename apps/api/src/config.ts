import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  /** Requests per minute per IP (all of a machine's browser sessions share one budget). */
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(600),
  WEB_ORIGIN: z.string().default('http://localhost:3000'),
  DATABASE_URL: z.string().optional(),
  ME_NETWORK: z.enum(['testnet', 'mainnet']).default('testnet'),
  ME_HUB_CHAIN_ID: z.string().default('mechain_400-1'),
  ME_HUB_RPC: z.string().default('https://beta-hub-26657.explorer-testnet.me'),
  ME_HUB_REST: z.string().default('https://beta-hub-1317.explorer-testnet.me'),
  ME_EVM_RPC_URL: z.string().default('http://118.175.0.249:8545'),
  ME_EVM_CHAIN_ID: z.coerce.number().int().positive().default(400),
  ME_PROOF_REGISTRY_ADDRESS: z
    .string()
    .default('0x1cAEFe5258c8beECC2a04f264d24Ad27ae9366AB'),
  ME_PROOF_REGISTRY_DEPLOY_TX: z
    .string()
    .default('0x86f4f3ce2ed7519717a04a58097d36451bff6e415562d3c3339836f50c113801'),
  ME_TICKET721_ADDRESS: z
    .string()
    .default('0xbac5DEf002111A805aEF0256fdb345982a6130E2'),
  ME_TICKET721_DEPLOY_TX: z
    .string()
    .default('0xe2cd672f20b721f540071e32e572e3596b77c0fc1e609b2f957740b28ae97fae'),
  ME_SAMPLE_REGISTER_EVENT_TX: z
    .string()
    .default('0xbc67f02592161763a4eb889ff20e30e4d03631cdae1d39c62f5b1ccded14cdf2'),
  // sdk: vendor SDK; rest: query ME_HUB_REST directly (no SDK); demo: simulated identities
  ME_ID_MODE: z.enum(['sdk', 'demo', 'rest']).default('sdk'),
  /** Demo only: "0xabc=alice,0xdef=alice" maps several wallets to one demo ME ID. */
  ME_ID_DEMO_ALIASES: z.string().optional(),
  SESSION_SECRET: z.string().min(16).default('dev-session-secret-change-me-32chars'),
  QUEUE_HMAC_SECRET: z.string().min(16).default('dev-queue-secret-change-me-32chars'),
  QR_HMAC_SECRET: z.string().min(16).default('dev-qr-secret-change-me-32chars'),
  PARTICIPANT_HMAC_SECRET: z.string().min(16).default('dev-part-secret-change-me-32chars'),
  PARTICIPANT_KEY_VERSION: z.coerce.number().int().positive().default(1),
  ATTESTER_PRIVATE_KEY: z.string().optional(),
  ATTESTER_KEY_ID: z.string().default('attester-v1'),
});

export type ApiConfig = z.infer<typeof envSchema>;

/** Parses ME_ID_DEMO_ALIASES ("0xabc=alice,0xdef=alice") into a lower-case address map. */
export function parseDemoAliases(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of (raw ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const [addr, alias] = pair.split('=').map((x) => x?.trim());
    if (addr && alias) out[addr.toLowerCase()] = alias;
  }
  return out;
}

export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  return envSchema.parse(env);
}
