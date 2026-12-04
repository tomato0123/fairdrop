import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { JsonRpcProvider } from 'ethers';
import { MetaEarthSDK } from 'meta-earth-js-sdk';
import { deriveParticipantKey } from '../../src/lottery/engine.js';

dotenv.config();

function redactIdentifier(val: string | undefined | null): string | null {
  if (!val) return null;
  if (val.length <= 8) return '***';
  return `${val.slice(0, 5)}...${val.slice(-4)} (sha256:${crypto
    .createHash('sha256')
    .update(val)
    .digest('hex')
    .slice(0, 12)})`;
}

async function main(): Promise<void> {
  const startedAtUtc = new Date().toISOString();
  const evmRpcUrl = process.env.ME_EVM_RPC_URL || 'http://118.175.0.249:8545';
  const evmChainId = Number(process.env.ME_EVM_CHAIN_ID || '400');

  console.log('=== Stage 3: ETH-derived Wallet & ME ID Identity Verification ===');
  console.log('UTC Timestamp:', startedAtUtc);

  const sdk = new MetaEarthSDK({
    config: {
      network: 'testnet',
      evmRpcUrl,
      evmChainId,
      timeout: 15_000,
    },
  });
  await sdk.initialize();

  // 1. Create ephemeral test wallets (NEVER output mnemonic or privateKey!)
  const ethWallet = await sdk.wallet.createMnemonicWallet(undefined, 0, 'eth');
  const pairedCosmosWallet = await sdk.wallet.createMnemonicWallet(ethWallet.mnemonic, 0, 'cosmos');

  const converted0x = sdk.wallet.convertMeTo0xAddress(ethWallet.address);
  const roundTripMe = sdk.wallet.convert0xToMeAddress(converted0x);

  const walletSummary = {
    ethMeAddress: ethWallet.address,
    ethAddressType: ethWallet.addressType,
    publicKeyLengthHex: ethWallet.publicKey?.length ?? 0,
    converted0xAddress: converted0x,
    roundTripMatches: roundTripMe === ethWallet.address,
    pairedCosmosAddress: pairedCosmosWallet.address,
    pairedCosmosAddressType: pairedCosmosWallet.addressType,
    secretsRedacted: true,
  };
  console.log('[Wallet Derivation & Conversion]', walletSummary);

  // 2. Balance checks (Hub + EVM)
  let hubBalance: unknown = null;
  let hubBalanceError: string | null = null;
  try {
    hubBalance = await sdk.wallet.getBalance(ethWallet.address, 'hub');
  } catch (err) {
    hubBalanceError = err instanceof Error ? err.message : String(err);
  }

  let evmBalanceWei: string | null = null;
  let evmBalanceError: string | null = null;
  try {
    const provider = new JsonRpcProvider(evmRpcUrl);
    const bal = await provider.getBalance(converted0x);
    evmBalanceWei = bal.toString();
    provider.destroy();
  } catch (err) {
    evmBalanceError = err instanceof Error ? err.message : String(err);
  }

  // 3. Negative ME ID lookups on fresh unbound test addresses
  const unboundMainLookup = await sdk.identity.getMeIdByAddress(pairedCosmosWallet.address);
  const unboundSubLookup = await sdk.identity.getMeIdBySubAccount(ethWallet.address);
  const unboundDidLookup = await sdk.identity.getMeIdByDid('9999999999999999999');

  console.log('[Negative Lookups]', {
    unboundMainLookup,
    unboundSubLookup,
    unboundDidLookup,
  });

  // 4. Positive ME ID lookup check:
  //    (a) SDK README example DID '5010874248025' or env ME_TEST_KNOWN_DID
  //    (b) Query public chain DID list endpoint (/metaearth/did/didAll or pagination limit=5) on Testnet
  //        to find a real testnet DID + bound subAccount if available, redacting raw values in report!
  const candidateDids: string[] = [];
  if (process.env.ME_TEST_KNOWN_DID) candidateDids.push(process.env.ME_TEST_KNOWN_DID);
  candidateDids.push('5010874248025'); // from official SDK README line 318

  let discoveredChainSampleCount = 0;
  let discoveryEndpointStatus = '';
  try {
    const hubRest = 'http://118.175.0.249:1317';
    const [resRev, resFwd] = await Promise.all([
      fetch(`${hubRest}/metaearth/did/did_infos?pagination.limit=30&pagination.reverse=true`),
      fetch(`${hubRest}/metaearth/did/did_infos?pagination.limit=30`),
    ]);
    discoveryEndpointStatus = `HTTP ${resRev.status} / ${resFwd.status}`;
    const mergedInfos: Array<{ did?: string; subAccount?: string; sub_account?: string }> = [];
    if (resRev.ok) {
      const d1 = (await resRev.json()) as { infos?: typeof mergedInfos };
      if (Array.isArray(d1.infos)) mergedInfos.push(...d1.infos);
    }
    if (resFwd.ok) {
      const d2 = (await resFwd.json()) as { infos?: typeof mergedInfos };
      if (Array.isArray(d2.infos)) mergedInfos.push(...d2.infos);
    }
    discoveredChainSampleCount = mergedInfos.length;

    // Prioritize entries that have a bound subAccount so we test main <-> subAccount unification!
    const withSub = mergedInfos.filter((i) => i.did && (i.subAccount || i.sub_account));
    const withoutSub = mergedInfos.filter((i) => i.did && !(i.subAccount || i.sub_account));
    for (const item of [...withSub.slice(0, 3), ...withoutSub.slice(0, 2)]) {
      if (item.did && !candidateDids.includes(item.did)) {
        candidateDids.unshift(item.did);
      }
    }
  } catch (err) {
    discoveryEndpointStatus = err instanceof Error ? err.message : String(err);
  }

  // Also try /metaearth/kyc/sub_account or /metaearth/did/didInfo if needed
  const positiveTests: Array<Record<string, unknown>> = [];
  const hmacSecret = 'poc-ephemeral-hmac-secret-2026';
  const sampleEventId = 'evt_meid_unification_test';

  for (const did of candidateDids.slice(0, 5)) {
    try {
      const byDid = await sdk.identity.getMeIdByDid(did);
      if (byDid.hasMeId && byDid.info) {
        const mainAddr = byDid.info.address;
        const subAddr = byDid.info.subAccount;

        const byAddr = mainAddr ? await sdk.identity.getMeIdByAddress(mainAddr) : null;
        const bySub = subAddr ? await sdk.identity.getMeIdBySubAccount(subAddr) : null;

        const keyFromMain = byAddr?.info?.did
          ? deriveParticipantKey(hmacSecret, sampleEventId, byAddr.info.did)
          : null;
        const keyFromSub = bySub?.info?.did
          ? deriveParticipantKey(hmacSecret, sampleEventId, bySub.info.did)
          : null;

        positiveTests.push({
          queriedDidRedacted: redactIdentifier(did),
          hasMeId: true,
          returnedFieldsPresent: Object.keys(byDid.info),
          statusField: byDid.info.status,
          kycLevelField: byDid.info.kycLevel,
          regionIdPresent: Boolean(byDid.info.regionId),
          mainAddressRedacted: redactIdentifier(mainAddr),
          subAccountPresent: Boolean(subAddr),
          subAccountRedacted: redactIdentifier(subAddr),
          byAddressResolvedSameDid: byAddr?.info?.did === byDid.info.did,
          bySubAccountResolvedSameDid: subAddr ? bySub?.info?.did === byDid.info.did : null,
          unifiedParticipantKeyMatches:
            subAddr && keyFromMain && keyFromSub ? keyFromMain === keyFromSub : null,
        });
      } else {
        positiveTests.push({
          queriedDidRedacted: redactIdentifier(did),
          hasMeId: false,
        });
      }
    } catch (err) {
      positiveTests.push({
        queriedDidRedacted: redactIdentifier(did),
        threwError: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // 5. Error handling verification: empty address & invalid/unreachable network must THROW, not return hasMeId: false
  let emptyAddressThrew = false;
  try {
    await sdk.identity.getMeIdByAddress('   ');
  } catch {
    emptyAddressThrew = true;
  }

  let malformedAddressOutcome: Record<string, unknown> = {};
  try {
    const res = await sdk.identity.getMeIdByAddress('not_a_valid_bech32_address_!!!');
    malformedAddressOutcome = { threw: false, result: res };
  } catch (err) {
    malformedAddressOutcome = {
      threw: true,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  sdk.destroy();

  const evidence = {
    timestampUtc: startedAtUtc,
    walletSummary,
    balances: {
      hubBalance,
      hubBalanceError,
      evmBalanceWei,
      evmBalanceError,
      hasGasForDeployment: evmBalanceWei !== null && BigInt(evmBalanceWei) > 0n,
    },
    negativeLookups: {
      unboundMainLookup,
      unboundSubLookup,
      unboundDidLookup,
    },
    chainDidDiscovery: {
      discoveryEndpointStatus,
      discoveredChainSampleCount,
    },
    positiveLookups: positiveTests,
    errorHandling: {
      emptyAddressThrew,
      malformedAddressOutcome,
    },
  };

  const outFile = path.resolve(process.cwd(), 'poc/identity-query/latest-evidence.json');
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(evidence, null, 2), 'utf8');
  console.log(`[SAVED] Identity & wallet evidence written to ${outFile}`);
}

main().catch((err) => {
  console.error('[FATAL]', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
