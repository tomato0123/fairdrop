import fs from 'node:fs';
import path from 'node:path';
import {
  LOTTERY_ALGORITHM_VERSION,
  LOTTERY_ALGORITHM_VERSION_V1_1,
  verifyLotteryBundle,
  verifyLotteryBundleV1_1,
  type FairDropLotteryBundleV1_1,
  type LotteryPublicBundle,
} from '@fairdrop/lottery';

function printUsage(): void {
  console.log(`
FairDrop Official Third-Party Verifier CLI (v1.0.0 & v1.1.0)
Usage:
  npx tsx cli/fairdrop-verify.ts <path-to-bundle.json>
`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printUsage();
    process.exit(0);
  }

  const targetPath = path.resolve(process.cwd(), args[0]);
  if (!fs.existsSync(targetPath)) {
    console.error(`[ERROR] Bundle file not found: ${targetPath}`);
    process.exit(1);
  }

  const raw = JSON.parse(fs.readFileSync(targetPath, 'utf8')) as
    | (LotteryPublicBundle & { algorithmVersion?: string })
    | FairDropLotteryBundleV1_1;

  const version =
    'algorithmVersion' in raw ? raw.algorithmVersion : raw.config?.algorithmVersion;

  if (version === LOTTERY_ALGORITHM_VERSION) {
    const res = verifyLotteryBundle(raw as LotteryPublicBundle);
    console.log(`[v1.0.0] Event: ${(raw as LotteryPublicBundle).config.eventId}`);
    if (res.valid) {
      console.log('[PASS] Independent recomputation matches v1.0.0 bundle 100%.');
      process.exit(0);
    }
    console.error('[FAIL]', res.errors);
    process.exit(2);
  }

  if (version === LOTTERY_ALGORITHM_VERSION_V1_1) {
    const b = raw as FairDropLotteryBundleV1_1;
    const res = verifyLotteryBundleV1_1(b);
    console.log(`[v1.1.0] Event: ${b.eventId} | Status: ${b.status}`);
    console.log(`  Participant Root: ${b.participantMerkleRoot}`);
    console.log(`  Result Root:      ${b.resultMerkleRoot}`);
    if (b.contractAddress && b.transactionHash) {
      console.log(`  On-chain Ref:     ${b.contractAddress} (tx: ${b.transactionHash})`);
    }
    if (res.valid) {
      console.log('[PASS] Independent recomputation + drand BLS signature verified 100%.');
      process.exit(0);
    }
    console.error('[FAIL]', res.errors);
    process.exit(2);
  }

  console.error(`[ERROR] Unsupported algorithmVersion: ${version}`);
  process.exit(1);
}

main().catch((err) => {
  console.error('[FATAL]', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
