export type BidErrorCode =
  | 'AUTH_REQUIRED'
  | 'AUTH_EXPIRED'
  | 'INVALID_PAYLOAD'
  | 'INVALID_AMOUNT'
  | 'AMOUNT_UNUSUALLY_HIGH'
  | 'AUCTION_NOT_FOUND'
  | 'AUCTION_NOT_LIVE'
  | 'AUCTION_ENDED'
  | 'USER_NOT_ALLOWED'
  | 'VERIFICATION_REQUIRED'
  | 'BIDDING_BANNED'
  | 'OWN_AUCTION'
  | 'BID_TOO_LOW'
  | 'ALREADY_HIGHEST'
  | 'RATE_LIMITED'
  | 'BUSY'
  | 'CONFLICT'
  | 'INTERNAL';

export class BidError extends Error {
  constructor(
    public readonly code: BidErrorCode,
    message: string,
    public readonly data?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'BidError';
  }
}
