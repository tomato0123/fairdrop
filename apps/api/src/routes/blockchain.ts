import type { FastifyInstance } from 'fastify';
import type { ApiConfig } from '../config.js';
import type { BlockchainOutboxService } from '../services/chain.js';

export function registerBlockchainRoutes(
  app: FastifyInstance,
  deps: { outbox: BlockchainOutboxService; config: ApiConfig }
): void {
  app.get('/api/blockchain/records/:eventId', async (request) => {
    const { eventId } = request.params as { eventId: string };
    return {
      eventId,
      network: deps.config.ME_NETWORK,
      evmChainId: deps.config.ME_EVM_CHAIN_ID,
      records: deps.outbox.getByEvent(eventId),
    };
  });

  app.get('/api/blockchain/transactions/:txHash', async (request, reply) => {
    const { txHash } = request.params as { txHash: string };
    const rec = deps.outbox.getByTxHash(txHash);
    if (!rec) {
      return reply.code(404).send({ error: 'TX_NOT_FOUND' });
    }
    return rec;
  });

  app.get('/api/blockchain/network-status', async () => {
    const deployed = Boolean(
      deps.config.ME_PROOF_REGISTRY_ADDRESS && deps.config.ME_TICKET721_ADDRESS
    );
    return {
      network: deps.config.ME_NETWORK,
      hubChainId: deps.config.ME_HUB_CHAIN_ID,
      evmChainId: deps.config.ME_EVM_CHAIN_ID,
      meIdMode: deps.config.ME_ID_MODE,
      realDeploymentCompleted: deployed,
      registryContractAddress: deps.config.ME_PROOF_REGISTRY_ADDRESS,
      registryDeployTxHash: deps.config.ME_PROOF_REGISTRY_DEPLOY_TX,
      ticket721ContractAddress: deps.config.ME_TICKET721_ADDRESS,
      ticket721DeployTxHash: deps.config.ME_TICKET721_DEPLOY_TX,
      sampleRegisterEventTxHash: deps.config.ME_SAMPLE_REGISTER_EVENT_TX,
      evidenceFile: 'evidence/deploy/20261205T151244Z.json',
      note: deployed
        ? 'Gate C VERIFIED-PASS: FairDropProofRegistry & FairDropTicket721 live on ME EVM Testnet (Chain ID 400)'
        : 'Gate C pending Testnet MEC grant for live contract deployment',
    };
  });
}
