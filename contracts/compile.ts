import fs from 'node:fs';
import path from 'node:path';
import solc from 'solc';

export interface CompiledContract {
  contractName: string;
  abi: unknown[];
  bytecode: string;
  deployedBytecode: string;
}

function findSolidityImport(importPath: string): { contents: string } | { error: string } {
  const candidates = [
    path.resolve(process.cwd(), 'node_modules', importPath),
    path.resolve(process.cwd(), 'contracts', importPath),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return { contents: fs.readFileSync(candidate, 'utf8') };
    }
  }
  return { error: `File not found: ${importPath}` };
}

export function compileSolidityContract(
  fileName: string,
  contractName: string,
  baseDir = path.resolve(process.cwd(), 'contracts')
): CompiledContract {
  const contractPath = path.resolve(baseDir, fileName);
  const source = fs.readFileSync(contractPath, 'utf8');

  const input = {
    language: 'Solidity',
    sources: {
      [fileName]: {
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

  const outputRaw = solc.compile(JSON.stringify(input), { import: findSolidityImport });
  const output = JSON.parse(outputRaw);

  if (output.errors) {
    const errors = output.errors.filter((e: { severity: string }) => e.severity === 'error');
    if (errors.length > 0) {
      const msg = errors.map((e: { formattedMessage: string }) => e.formattedMessage).join('\n');
      throw new Error(`Solidity compilation failed:\n${msg}`);
    }
  }

  const compiled = output.contracts[fileName][contractName];
  return {
    contractName,
    abi: compiled.abi,
    bytecode: '0x' + compiled.evm.bytecode.object,
    deployedBytecode: '0x' + compiled.evm.deployedBytecode.object,
  };
}

export function compileFairDropRegistry(): CompiledContract {
  return compileSolidityContract('FairDropProofRegistry.sol', 'FairDropProofRegistry');
}

export function compileFairDropTicket721(): CompiledContract {
  return compileSolidityContract('FairDropTicket721.sol', 'FairDropTicket721');
}

export function compileFairDropEscrow(): CompiledContract {
  return compileSolidityContract('FairDropEscrow.sol', 'FairDropEscrow');
}
