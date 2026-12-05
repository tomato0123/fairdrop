import crypto from 'node:crypto';

export interface MerkleProofStep {
  position: 'left' | 'right';
  hash: `0x${string}`;
}

export interface MerkleTreeResult {
  root: `0x${string}`;
  leaves: `0x${string}`[];
  getProof(index: number): MerkleProofStep[];
}

export function hashLeaf(leafRaw: string): Buffer {
  return crypto
    .createHash('sha256')
    .update(Buffer.concat([Buffer.from([0x00]), Buffer.from(leafRaw, 'utf8')]))
    .digest();
}

export function hashNode(left: Buffer, right: Buffer): Buffer {
  return crypto
    .createHash('sha256')
    .update(Buffer.concat([Buffer.from([0x01]), left, right]))
    .digest();
}

export function buildMerkleTree(leavesRaw: string[]): MerkleTreeResult {
  if (leavesRaw.length === 0) {
    const emptyRoot = ('0x' +
      crypto.createHash('sha256').update('EMPTY_MERKLE_TREE').digest('hex')) as `0x${string}`;
    return {
      root: emptyRoot,
      leaves: [],
      getProof: () => [],
    };
  }

  const levels: Buffer[][] = [leavesRaw.map(hashLeaf)];
  while (levels[levels.length - 1].length > 1) {
    const current = levels[levels.length - 1];
    const next: Buffer[] = [];
    for (let i = 0; i < current.length; i += 2) {
      const left = current[i];
      const right = i + 1 < current.length ? current[i + 1] : left;
      next.push(hashNode(left, right));
    }
    levels.push(next);
  }

  const root = ('0x' + levels[levels.length - 1][0].toString('hex')) as `0x${string}`;
  const leaves = levels[0].map((b) => ('0x' + b.toString('hex')) as `0x${string}`);

  const getProof = (index: number): MerkleProofStep[] => {
    if (index < 0 || index >= levels[0].length) {
      throw new Error(`Merkle leaf index out of bounds: ${index}`);
    }
    const proof: MerkleProofStep[] = [];
    let idx = index;
    for (let lvl = 0; lvl < levels.length - 1; lvl++) {
      const nodes = levels[lvl];
      const isRight = idx % 2 === 1;
      const siblingIdx = isRight ? idx - 1 : idx + 1;
      const sibling = siblingIdx < nodes.length ? nodes[siblingIdx] : nodes[idx];
      proof.push({
        position: isRight ? 'left' : 'right',
        hash: ('0x' + sibling.toString('hex')) as `0x${string}`,
      });
      idx = Math.floor(idx / 2);
    }
    return proof;
  };

  return { root, leaves, getProof };
}

export function verifyMerkleProof(
  leafRaw: string,
  proof: MerkleProofStep[],
  expectedRoot: string
): boolean {
  let current = hashLeaf(leafRaw);
  for (const step of proof) {
    const sibling = Buffer.from(step.hash.replace(/^0x/i, ''), 'hex');
    current = step.position === 'left' ? hashNode(sibling, current) : hashNode(current, sibling);
  }
  const computed = '0x' + current.toString('hex');
  return computed.toLowerCase() === expectedRoot.toLowerCase();
}
