import crypto from 'node:crypto';
import type { IdentitySource, IdentityVerificationStatus } from '@fairdrop/shared';
import { MetaEarthSDK } from 'meta-earth-js-sdk';
import { MeIdAdapterError } from './errors.js';
import { deriveParticipantKey } from './participant-key.js';
import { DEFAULT_MEID_POLICY, meetsKycPolicy, type MeIdEligibilityPolicy } from './policy.js';

export interface MeIdAdapterConfig {
  network: 'testnet' | 'mainnet';
  expectedHubChainId: string;
  evmRpcUrl: string;
  evmChainId: number;
  mode: 'sdk' | 'demo';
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
  async assertHubNetworkMatches(): Promise<{ networkId: string; blockHeight: string }> {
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
      const demoDid = `demo:${address.toLowerCase()}`;
      return this.buildResult({
        did: demoDid,
        status: 'ACTIVE',
        kycLevel: 'KYC_LEVEL_TWO',
        source: 'DEMO',
        isDemo: true,
        mainAddress: address,
      });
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
