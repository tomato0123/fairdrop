import { MeIdAdapterError } from './errors.js';

/**
 * ME Hub REST (Cosmos gRPC-gateway) lookup of ME IDs, ported from the sister project's
 * RestMeIdProvider (decision D-015 there): the vendor SDK only wrapped these GET endpoints.
 *
 *   GET /metaearth/kyc/QuerySubAccountDidResponse?sub_account=me1…   (ETH sub-account bound to an ME ID)
 *   GET /metaearth/did/did?address=me1…                              (ME main account)
 *
 * Only explicit "not found" answers mean "no ME ID". Network errors, timeouts and other HTTP errors
 * throw NETWORK_ERROR so a node outage never reads as a missing identity.
 */
export interface RestDidInfo {
  did: string;
  address?: string;
  status?: string;
  kycLevel?: string;
  sub_account?: string;
}

export const ME_REST_SUB_ACCOUNT_PATH = '/metaearth/kyc/QuerySubAccountDidResponse';
export const ME_REST_MAIN_ACCOUNT_PATH = '/metaearth/did/did';
const NOT_FOUND_MARKERS = ['DID not found', 'failed to get DID by sub-account'];

export class MeHubRestClient {
  constructor(
    private readonly baseUrl: string,
    private readonly fetchFn: typeof fetch = fetch,
    private readonly timeoutMs = 8_000
  ) {
    if (!baseUrl) throw new Error('ME Hub REST base URL is required for ME_ID_MODE=rest');
  }

  /** Looks up the DID bound to `meAddress` as a sub-account first or as a main account first. */
  async lookup(meAddress: string, order: 'sub-first' | 'main-first'): Promise<RestDidInfo | null> {
    const sub = () => this.query(ME_REST_SUB_ACCOUNT_PATH, { sub_account: meAddress });
    const main = () => this.query(ME_REST_MAIN_ACCOUNT_PATH, { address: meAddress });
    return order === 'sub-first' ? ((await sub()) ?? (await main())) : ((await main()) ?? (await sub()));
  }

  async nodeNetwork(): Promise<{ network?: string; blockHeight?: string }> {
    const info = (await this.getJson('/cosmos/base/tendermint/v1beta1/node_info')) as {
      default_node_info?: { network?: string };
    } | null;
    const latest = (await this.getJson('/cosmos/base/tendermint/v1beta1/blocks/latest')) as {
      block?: { header?: { height?: string } };
    } | null;
    return { network: info?.default_node_info?.network, blockHeight: latest?.block?.header?.height };
  }

  private async getJson(path: string): Promise<unknown> {
    const url = new URL(path, this.baseUrl);
    let res: Response;
    try {
      res = await this.fetchFn(url, { signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (err) {
      throw new MeIdAdapterError('NETWORK_ERROR', `ME Hub REST unreachable (${url.origin}${path})`, err);
    }
    if (!res.ok) {
      throw new MeIdAdapterError('NETWORK_ERROR', `ME Hub REST HTTP ${res.status} (${url.origin}${path})`);
    }
    return res.json().catch(() => null);
  }

  private async query(path: string, params: Record<string, string>): Promise<RestDidInfo | null> {
    const url = new URL(path, this.baseUrl);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    let res: Response;
    let body: { info?: RestDidInfo | null; message?: string } | null;
    try {
      res = await this.fetchFn(url, { signal: AbortSignal.timeout(this.timeoutMs) });
      body = await res.json().catch(() => null);
    } catch (err) {
      throw new MeIdAdapterError(
        'NETWORK_ERROR',
        `ME ID lookup failed: ${(err as Error).message} (${url.origin}${path})`,
        err
      );
    }
    if (res.ok) return body?.info?.did ? body.info : null;
    const message = body?.message ?? '';
    if (NOT_FOUND_MARKERS.some((m) => message.includes(m))) return null;
    throw new MeIdAdapterError(
      'NETWORK_ERROR',
      `ME ID lookup failed: HTTP ${res.status} ${message} (${url.origin}${path})`.trim()
    );
  }
}
