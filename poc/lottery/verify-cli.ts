import fs from 'node:fs';
import path from 'node:path';
import {
  LOTTERY_ALGORITHM_VERSION,
  createSeedCommitment,
  deriveParticipantKey,
  executeDeterministicLottery,
  verifyLotteryBundle,
  type LotteryPublicBundle,
  type ParticipantEntry,
} from '../../src/lottery/engine.js';

function printUsage(): void {
  console.log(`
FairDrop Standalone Third-Party Lottery Verifier CLI
Usage:
  npx tsx poc/lottery/verify-cli.ts <path-to-bundle.json>
  npx tsx poc/lottery/verify-cli.ts --generate-demo [output-path.json]
`);
}

function generateDemoBundle(outputPath: string): void {
  const hmacSecret = 'demo-organizer-hmac-secret-do-not-expose-in-prod';
  const eventId = 'evt_fairdrop_demo_2026';
  const secretSeed = 'organizer_precommitted_random_seed_9f8a7b6c5d4e3f2a1b';
  const seedCommitment = createSeedCommitment(secretSeed);

  const participants: ParticipantEntry[] = Array.from({ length: 20 }, (_, i) => ({
    participantKey: deriveParticipantKey(hmacSecret, eventId, `did:me:demo_user_${i + 1}`),
    registeredAtIso: new Date(Date.UTC(2026, 11, 5, 0, i, 0)).toISOString(),
    ticketTier: 'GENERAL_ADMISSION',
  }));

  const bundle = executeDeterministicLottery({
    config: {
      eventId,
      algorithmVersion: LOTTERY_ALGORITHM_VERSION,
      quota: 5,
      seedCommitment,
      beaconRound: 4512300,
    },
    participants,
    revealedSecretSeed: secretSeed,
    beaconEvidence: {
      provider: 'drand-quicknet-demo',
      round: 4512300,
      randomnessHex: '8f4d9a2e1c6b7038495a1e2d3c4b5a69788796a5b4c3d2e1f009182736455463',
    },
  });

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, JSON.stringify(bundle, null, 2), 'utf8');
  console.log(`[GENERATED] Demo public bundle written to: ${outputPath}`);
  console.log(`  Event ID:               ${bundle.config.eventId}`);
  console.log(`  Algorithm Version:      ${bundle.config.algorithmVersion}`);
  console.log(`  Seed Commitment:        ${bundle.config.seedCommitment}`);
  console.log(`  Participant MerkleRoot: ${bundle.participantMerkleRoot}`);
  console.log(`  Result MerkleRoot:      ${bundle.resultMerkleRoot}`);
  console.log(`  Winners (${bundle.winners.length}):            ${bundle.winners.slice(0, 2).join(', ')} ...`);
  console.log(`  Waitlist (${bundle.waitlist.length}):          ${bundle.waitlist.slice(0, 2).join(', ')} ...`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    printUsage();
    process.exit(0);
  }

  if (args[0] === '--generate-demo') {
    const outPath = path.resolve(
      process.cwd(),
      args[1] || 'poc/lottery/sample-public-bundle.json'
    );
    generateDemoBundle(outPath);
    const raw = fs.readFileSync(outPath, 'utf8');
    const parsed = JSON.parse(raw) as LotteryPublicBundle;
    const verification = verifyLotteryBundle(parsed);
    console.log(`[SELF-VERIFY] Valid: ${verification.valid}`);
    if (!verification.valid) {
      console.error(verification.errors);
      process.exit(1);
    }
    return;
  }

  const targetPath = path.resolve(process.cwd(), args[0]);
  if (!fs.existsSync(targetPath)) {
    console.error(`[ERROR] Bundle file not found: ${targetPath}`);
    process.exit(1);
  }

  const raw = fs.readFileSync(targetPath, 'utf8');
  const bundle = JSON.parse(raw) as LotteryPublicBundle;
  const result = verifyLotteryBundle(bundle);

  console.log('=== FairDrop Third-Party Lottery Verification ===');
  console.log(`Event ID:               ${bundle.config.eventId}`);
  console.log(`Algorithm Version:      ${bundle.config.algorithmVersion}`);
  console.log(`Participants Count:     ${bundle.canonicalParticipants.length}`);
  console.log(`Participant MerkleRoot: ${bundle.participantMerkleRoot}`);
  console.log(`Seed Commitment:        ${bundle.config.seedCommitment}`);
  console.log(`Status:                 ${bundle.status}`);
  console.log(`Result MerkleRoot:      ${bundle.resultMerkleRoot}`);

  if (result.valid) {
    console.log('[PASS] Independent recomputation matches published Winners, Waitlist, and Roots 100%.');
    process.exit(0);
  } else {
    console.error('[FAIL] Verification failed with errors:');
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(2);
  }
}

main().catch((err) => {
  console.error('[FATAL]', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
