// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import "@openzeppelin/contracts/access/AccessControl.sol";

/**
 * @title FairDropTicket721 (v1)
 * @notice OpenZeppelin ERC-721 ticket contract with controlled official transfer channel
 *         and state guards (checked-in, revoked, or expired tickets cannot be transferred).
 */
contract FairDropTicket721 is ERC721, AccessControl {
    bytes32 public constant ISSUER_ROLE = keccak256("ISSUER_ROLE");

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

    bool public officialTransferOnly = true;
    uint256 private _nextTokenId = 1;
    bool private _inOfficialTransfer;

    mapping(uint256 => TicketData) public ticketInfo;

    event TicketMinted(
        uint256 indexed tokenId,
        address indexed to,
        bytes32 indexed eventId,
        uint64 expiresAt
    );
    event TicketCheckedIn(uint256 indexed tokenId);
    event TicketRevoked(uint256 indexed tokenId);
    event OfficialTicketTransfer(
        uint256 indexed tokenId,
        address indexed from,
        address indexed to,
        uint32 newTokenVersion
    );
    event OfficialTransferOnlyUpdated(bool enabled);

    error InvalidRecipient();
    error NonexistentToken(uint256 tokenId);
    error DirectTransferDisabled();
    error TicketNotTransferable(uint256 tokenId, TicketState state);
    error TicketExpired(uint256 tokenId, uint64 expiresAt);
    error InvalidOwner(address expected, address actual);

    constructor() ERC721("FairDrop Event Ticket", "FDTKT") {
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _grantRole(ISSUER_ROLE, msg.sender);
    }

    function setOfficialTransferOnly(bool enabled) external onlyRole(DEFAULT_ADMIN_ROLE) {
        officialTransferOnly = enabled;
        emit OfficialTransferOnlyUpdated(enabled);
    }

    function mintTicket(
        address to,
        bytes32 eventId,
        uint64 expiresAt
    ) external onlyRole(ISSUER_ROLE) returns (uint256 tokenId) {
        if (to == address(0)) revert InvalidRecipient();
        tokenId = _nextTokenId++;
        ticketInfo[tokenId] = TicketData({
            eventId: eventId,
            expiresAt: expiresAt,
            tokenVersion: 1,
            state: TicketState.ACTIVE
        });
        _safeMint(to, tokenId);
        emit TicketMinted(tokenId, to, eventId, expiresAt);
    }

    function checkIn(uint256 tokenId) external onlyRole(ISSUER_ROLE) {
        TicketData storage t = ticketInfo[tokenId];
        if (t.state == TicketState.NONE) revert NonexistentToken(tokenId);
        if (t.state != TicketState.ACTIVE) revert TicketNotTransferable(tokenId, t.state);
        if (block.timestamp > t.expiresAt) revert TicketExpired(tokenId, t.expiresAt);
        t.state = TicketState.CHECKED_IN;
        emit TicketCheckedIn(tokenId);
    }

    function revoke(uint256 tokenId) external onlyRole(ISSUER_ROLE) {
        TicketData storage t = ticketInfo[tokenId];
        if (t.state == TicketState.NONE) revert NonexistentToken(tokenId);
        t.state = TicketState.REVOKED;
        emit TicketRevoked(tokenId);
    }

    function officialTransfer(
        address from,
        address to,
        uint256 tokenId
    ) external onlyRole(ISSUER_ROLE) returns (uint32 newVersion) {
        if (to == address(0)) revert InvalidRecipient();
        address currentOwner = ownerOf(tokenId);
        if (currentOwner != from) revert InvalidOwner(from, currentOwner);

        TicketData storage t = ticketInfo[tokenId];
        if (t.state != TicketState.ACTIVE) revert TicketNotTransferable(tokenId, t.state);
        if (block.timestamp > t.expiresAt) revert TicketExpired(tokenId, t.expiresAt);

        t.tokenVersion += 1;
        newVersion = t.tokenVersion;

        _inOfficialTransfer = true;
        _update(to, tokenId, address(0));
        _inOfficialTransfer = false;

        emit OfficialTicketTransfer(tokenId, from, to, newVersion);
    }

    function _update(
        address to,
        uint256 tokenId,
        address auth
    ) internal override returns (address) {
        address from = _ownerOf(tokenId);
        // Allow minting (from == address(0)) and burning (to == address(0)) or officialTransfer
        if (from != address(0) && to != address(0)) {
            if (officialTransferOnly && !_inOfficialTransfer) {
                revert DirectTransferDisabled();
            }
            TicketData storage t = ticketInfo[tokenId];
            if (t.state != TicketState.ACTIVE) revert TicketNotTransferable(tokenId, t.state);
            if (block.timestamp > t.expiresAt) revert TicketExpired(tokenId, t.expiresAt);
        }
        return super._update(to, tokenId, auth);
    }

    function supportsInterface(bytes4 interfaceId)
        public
        view
        override(ERC721, AccessControl)
        returns (bool)
    {
        return super.supportsInterface(interfaceId);
    }
}
