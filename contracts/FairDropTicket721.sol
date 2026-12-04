// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title FairDropTicket721
 * @notice Controlled-transfer ERC-721 / MRC-721 compatible ticket PoC for Section 14.
 *         Enforces official transfer channel and blocks transfer when checked-in, revoked, or expired.
 */
contract FairDropTicket721 {
    enum TicketState {
        NONE,
        ACTIVE,
        CHECKED_IN,
        REVOKED
    }

    struct TicketData {
        bytes32 eventId;
        uint64 expiresAt;
        uint32 tokenVersion;
        TicketState state;
    }

    string public name = "FairDrop Event Ticket";
    string public symbol = "FDTKT";
    address public issuer;
    bool public officialTransferOnly = true;
    uint256 private nextTokenId = 1;

    mapping(uint256 => address) private _owners;
    mapping(address => uint256) private _balances;
    mapping(uint256 => TicketData) public ticketInfo;

    event Transfer(address indexed from, address indexed to, uint256 indexed tokenId);
    event TicketCheckedIn(uint256 indexed tokenId);
    event TicketRevoked(uint256 indexed tokenId);
    event OfficialTicketTransfer(
        uint256 indexed tokenId,
        address indexed from,
        address indexed to,
        uint32 newTokenVersion
    );

    error Unauthorized();
    error InvalidRecipient();
    error NonexistentToken(uint256 tokenId);
    error DirectTransferDisabled();
    error TicketNotTransferable(uint256 tokenId, TicketState state);
    error TicketExpired(uint256 tokenId, uint64 expiresAt);

    constructor() {
        issuer = msg.sender;
    }

    modifier onlyIssuer() {
        if (msg.sender != issuer) revert Unauthorized();
        _;
    }

    function balanceOf(address ownerAddr) external view returns (uint256) {
        if (ownerAddr == address(0)) revert InvalidRecipient();
        return _balances[ownerAddr];
    }

    function ownerOf(uint256 tokenId) public view returns (address) {
        address o = _owners[tokenId];
        if (o == address(0)) revert NonexistentToken(tokenId);
        return o;
    }

    function mintTicket(
        address to,
        bytes32 eventId,
        uint64 expiresAt
    ) external onlyIssuer returns (uint256 tokenId) {
        if (to == address(0)) revert InvalidRecipient();
        tokenId = nextTokenId++;
        _owners[tokenId] = to;
        _balances[to] += 1;
        ticketInfo[tokenId] = TicketData({
            eventId: eventId,
            expiresAt: expiresAt,
            tokenVersion: 1,
            state: TicketState.ACTIVE
        });
        emit Transfer(address(0), to, tokenId);
    }

    function checkIn(uint256 tokenId) external onlyIssuer {
        TicketData storage t = ticketInfo[tokenId];
        if (t.state != TicketState.ACTIVE) revert TicketNotTransferable(tokenId, t.state);
        if (block.timestamp > t.expiresAt) revert TicketExpired(tokenId, t.expiresAt);
        t.state = TicketState.CHECKED_IN;
        emit TicketCheckedIn(tokenId);
    }

    function revoke(uint256 tokenId) external onlyIssuer {
        TicketData storage t = ticketInfo[tokenId];
        if (t.state == TicketState.NONE) revert NonexistentToken(tokenId);
        t.state = TicketState.REVOKED;
        emit TicketRevoked(tokenId);
    }

    function transferFrom(address, address, uint256) external view {
        if (officialTransferOnly) revert DirectTransferDisabled();
    }

    function officialTransfer(
        address from,
        address to,
        uint256 tokenId
    ) external onlyIssuer returns (uint32 newVersion) {
        if (to == address(0)) revert InvalidRecipient();
        if (ownerOf(tokenId) != from) revert Unauthorized();
        TicketData storage t = ticketInfo[tokenId];
        if (t.state != TicketState.ACTIVE) revert TicketNotTransferable(tokenId, t.state);
        if (block.timestamp > t.expiresAt) revert TicketExpired(tokenId, t.expiresAt);

        _balances[from] -= 1;
        _balances[to] += 1;
        _owners[tokenId] = to;
        t.tokenVersion += 1;
        newVersion = t.tokenVersion;

        emit Transfer(from, to, tokenId);
        emit OfficialTicketTransfer(tokenId, from, to, newVersion);
    }
}
