export type MeIdErrorCode =
  | 'NOT_BOUND'
  | 'INACTIVE'
  | 'INSUFFICIENT_KYC'
  | 'NETWORK_ERROR'
  | 'INVALID_ADDRESS';

export class MeIdAdapterError extends Error {
  constructor(
    public readonly code: MeIdErrorCode,
    message: string,
    public readonly causeError?: unknown
  ) {
    super(message);
    this.name = 'MeIdAdapterError';
  }
}
