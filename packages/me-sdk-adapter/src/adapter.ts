import crypto from 'node:crypto';
import type { IdentitySource, IdentityVerificationStatus } from '@fairdrop/shared';
import { MetaEarthSDK } from 'meta-earth-js-sdk';
import { evmToMeAddress } from './bech32.js';
import { MeIdAdapterError } from './errors.js';
import { deriveParticipantKey } from './participant-key.js';
import { DEFAULT_MEID_POLICY, meetsKycPolicy, type MeIdEligibilityPolicy } from './policy.js';
import { MeHubRestClient } from './rest-client.js';

/**
 * - sdk:  vendor meta-earth-js-sdk (original path)
 * - rest: query the ME Hub REST API directly (no SDK; see rest-client.ts)
 * - demo: every address is ACTIVE with a synthetic DID (explicitly tagged isDemo)
 */
export type MeIdMode = 'sdk' | 'demo' | 'rest';

export interface MeIdAdapterConfig {
  network: 'testnet' | 'mainnet';
  expectedHubChainId: string;
  evmRpcUrl: string;
  evmChainId: number;
  mode: MeIdMode;
  /** ME Hub REST base URL (ME_HUB_REST); required for mode=rest. */
  restUrl?: string;
  /** Injected fetch (tests). */
  fetchFn?: typeof fetch;
  /**
   * Demo only: map lower-case 0x addresses to one demo DID, to show "two wallets, one ME ID"
   * (ME_ID_DEMO_ALIASES="0xabc=alice,0xdef=alice").
   */
  demoAliases?: Record<string, string>;
  participantHmacSecret: string;
  participantKeyVersion: number;
  policy?: MeIdEligibilityPolicy;
  timeoutMs?: number;
}

export interface VerifiedIdentityResult {
  eligible: boolean;
  isDemo: boolean;
  source: IdentitySource;
  didReferenceHash: string;
  verificationStatus: IdentityVerificationStatus;
  kycLevel: string;
  mainAddress?: string;
  subAccount?: string;
  participantKeyForEvent(eventId: string): string;
}

export class MeSdkIdentityAdapter {
  private sdk: MetaEarthSDK | null = null;
  private readonly policy: MeIdEligibilityPolicy;

  constructor(private readonly config: MeIdAdapterConfig) {
    this.policy = config.policy ?? DEFAULT_MEID_POLICY;
  }

  private async getSdk(): Promise<MetaEarthSDK> {
    if (!this.sdk) {
      this.sdk = new MetaEarthSDK({
        config: {
          network: this.config.network,
          evmRpcUrl: this.config.evmRpcUrl,
          evmChainId: this.config.evmChainId,
          timeout: this.config.timeoutMs ?? 15_000,
        },
      });
      await this.sdk.initialize();
    }
    return this.sdk;
  }

  /**
   * Decision D6: Cross-check SDK's internal Hub endpoint network ID against env config
   * without modifying vendor/meta-earth-js-sdk source.
   */
  private restClient: MeHubRestClient | null = null;

  private getRest(): MeHubRestClient {
    if (!this.restClient) {
      this.restClient = new MeHubRestClient(
        this.config.restUrl ?? '',
        this.config.fetchFn ?? fetch,
        this.config.timeoutMs ?? 8_000
      );
    }
    return this.restClient;
  }

  async assertHubNetworkMatches(): Promise<{ networkId: string; blockHeight: string }> {
    if (this.config.mode === 'rest') {
      const { network, blockHeight } = await this.getRest().nodeNetwork();
      if (network !== this.config.expectedHubChainId) {
        throw new MeIdAdapterError(
          'NETWORK_ERROR',
          `Hub network mismatch: expected ${this.config.expectedHubChainId}, got ${network}`
        );
      }
      return { networkId: network, blockHeight: blockHeight ?? '0' };
    }
    const sdk = await this.getSdk();
    try {
      const status = (await sdk.wallet.getNetworkStatus('hub')) as {
        result?: {
          node_info?: { network?: string };
          sync_info?: { latest_block_height?: string };
        };
      };
      const actualNetwork = status?.result?.node_info?.network;
      const blockHeight = status?.result?.sync_info?.latest_block_height ?? '0';
      if (actualNetwork !== this.config.expectedHubChainId) {
        throw new MeIdAdapterError(
          'NETWORK_ERROR',
          `Hub network mismatch: expected ${this.config.expectedHubChainId}, got ${actualNetwork}`
        );
      }
      return { networkId: actualNetwork, blockHeight };
    } catch (err) {
      if (err instanceof MeIdAdapterError) throw err;
      throw new MeIdAdapterError('NETWORK_ERROR', 'Failed to query ME Hub network status', err);
    }
  }

  async convert0xToMeAddress(address0x: string): Promise<string> {
    if (this.config.mode !== 'sdk') {
      try {
        return evmToMeAddress(address0x);
      } catch (err) {
        throw new MeIdAdapterError('INVALID_ADDRESS', 'Invalid 0x address', err);
      }
    }
    const sdk = await this.getSdk();
    try {
      return sdk.wallet.convert0xToMeAddress(address0x);
    } catch (err) {
      throw new MeIdAdapterError('INVALID_ADDRESS', 'Invalid 0x address', err);
    }
  }

  async verifyByAddressOrSubAccount(params: {
    address: string;
    addressType: 'eth' | 'cosmos';
  }): Promise<VerifiedIdentityResult> {
    const { address, addressType } = params;

    if (this.config.mode === 'demo') {
      const alias = this.config.demoAliases?.[address.trim().toLowerCase()];
      const demoDid = alias ? `demo:alias:${alias.trim().toLowerCase()}` : `demo:${address.toLowerCase()}`;
      return this.buildResult({
        did: demoDid,
        status: 'ACTIVE',
        kycLevel: 'KYC_LEVEL_TWO',
        source: 'DEMO',
        isDemo: true,
        mainAddress: address,
      });
    }

    if (this.config.mode === 'rest') {
      return this.verifyViaRest(address.trim(), addressType);
    }

    const sdk = await this.getSdk();
    let meAddr = address.trim();
    if (meAddr.startsWith('0x')) {
      meAddr = await this.convert0xToMeAddress(meAddr);
    }

    let lookup;
    try {
      lookup =
        addressType === 'eth'
          ? await sdk.identity.getMeIdBySubAccount(meAddr)
          : await sdk.identity.getMeIdByAddress(meAddr);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes('decoding bech32') || msg.toLowerCase().includes('invalid address')) {
        throw new MeIdAdapterError('INVALID_ADDRESS', msg, err);
      }
      throw new MeIdAdapterError('NETWORK_ERROR', `ME ID lookup failed: ${msg}`, err);
    }

    if (!lookup.hasMeId || !lookup.info?.did) {
      throw new MeIdAdapterError('NOT_BOUND', 'No ME ID bound to this account');
    }

    const policyCheck = meetsKycPolicy(lookup.info.status, lookup.info.kycLevel, this.policy);
    if (!policyCheck.eligible) {
      throw new MeIdAdapterError(
        policyCheck.reason!,
        `ME ID failed eligibility policy (${policyCheck.reason}): status=${lookup.info.status}, kyc=${lookup.info.kycLevel}`
      );
    }

    return this.buildResult({
      did: lookup.info.did,
      status: 'ACTIVE',
      kycLevel: lookup.info.kycLevel || 'KYC_LEVEL_NONE',
      source: 'ME_SDK',
      isDemo: false,
      mainAddress: lookup.info.address,
      subAccount: lookup.info.subAccount,
    });
  }

  private async verifyViaRest(
    address: string,
    addressType: 'eth' | 'cosmos'
  ): Promise<VerifiedIdentityResult> {
    let meAddr = address;
    if (meAddr.toLowerCase().startsWith('0x')) {
      meAddr = await this.convert0xToMeAddress(meAddr);
    } else if (!/^me1[02-9ac-hj-np-z]{38}$/.test(meAddr.toLowerCase())) {
      throw new MeIdAdapterError('INVALID_ADDRESS', 'Address must be 0x… or me1…');
    }
    // An EVM wallet normally joins an ME ID as an ETH sub-account; an eth-key main account has the
    // same bytes, so fall back to the other lookup.
    const info = await this.getRest().lookup(meAddr, addressType === 'eth' ? 'sub-first' : 'main-first');
    if (!info?.did) {
      throw new MeIdAdapterError('NOT_BOUND', 'No ME ID bound to this account');
    }
    const policyCheck = meetsKycPolicy(info.status, info.kycLevel, this.policy);
    if (!policyCheck.eligible) {
      throw new MeIdAdapterError(
        policyCheck.reason!,
        `ME ID failed eligibility policy (${policyCheck.reason}): status=${info.status}, kyc=${info.kycLevel}`
      );
    }
    return this.buildResult({
      did: info.did,
      status: 'ACTIVE',
      kycLevel: info.kycLevel || 'KYC_LEVEL_NONE',
      source: 'ME_REST',
      isDemo: false,
      mainAddress: info.address,
      subAccount: info.sub_account,
    });
  }

  private buildResult(input: {
    did: string;
    status: IdentityVerificationStatus;
    kycLevel: string;
    source: IdentitySource;
    isDemo: boolean;
    mainAddress?: string;
    subAccount?: string;
  }): VerifiedIdentityResult {
    const didReferenceHash =
      '0x' + crypto.createHash('sha256').update(input.did.trim().toLowerCase()).digest('hex');

    return {
      eligible: true,
      isDemo: input.isDemo,
      source: input.source,
      didReferenceHash,
      verificationStatus: input.status,
      kycLevel: input.kycLevel,
      mainAddress: input.mainAddress,
      subAccount: input.subAccount,
      participantKeyForEvent: (eventId: string) =>
        deriveParticipantKey(
          this.config.participantHmacSecret,
          `${eventId}:v${this.config.participantKeyVersion}`,
          input.did
        ),
    };
  }

  destroy(): void {
    this.sdk?.destroy();
    this.sdk = null;
  }
}
