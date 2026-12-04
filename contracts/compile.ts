import fs from 'node:fs';
import path from 'node:path';
import solc from 'solc';

export interface CompiledContract {
  contractName: string;
  abi: unknown[];
  bytecode: string;
  deployedBytecode: string;
}

export function compileFairDropRegistry(): CompiledContract {
  const contractPath = path.resolve(process.cwd(), 'contracts', 'FairDropProofRegistry.sol');
  const source = fs.readFileSync(contractPath, 'utf8');

  const input = {
    language: 'Solidity',
    sources: {
      'FairDropProofRegistry.sol': {
        content: source,
      },
    },
    settings: {
      optimizer: {
        enabled: true,
        runs: 200,
      },
      evmVersion: 'paris',
      outputSelection: {
        '*': {
          '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'],
        },
      },
    },
  };

  const outputRaw = solc.compile(JSON.stringify(input));
  const output = JSON.parse(outputRaw);

  if (output.errors) {
    const errors = output.errors.filter((e: { severity: string }) => e.severity === 'error');
    if (errors.length > 0) {
      const msg = errors.map((e: { formattedMessage: string }) => e.formattedMessage).join('\n');
      throw new Error(`Solidity compilation failed:\n${msg}`);
    }
  }

  const compiled = output.contracts['FairDropProofRegistry.sol']['FairDropProofRegistry'];
  return {
    contractName: 'FairDropProofRegistry',
    abi: compiled.abi,
    bytecode: '0x' + compiled.evm.bytecode.object,
    deployedBytecode: '0x' + compiled.evm.deployedBytecode.object,
  };
}
