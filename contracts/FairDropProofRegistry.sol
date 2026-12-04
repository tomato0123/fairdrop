// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title FairDropProofRegistry
 * @notice Minimal on-chain proof registry and optional attester-based nullifier guard
 *         for FairDrop x Meta Earth Technical Verification PoC.
 * @dev Stores only cryptographic hashes (bytes32) and pseudonymous nullifiers.
 *      Never store raw DID, PII, email, phone, or QR tokens on-chain.
 */
contract FairDropProofRegistry {
    struct EventProof {
        address creator;
        bytes32 configHash;
        bytes32 seedCommitment;
        bytes32 participantRoot;
        bytes32 resultRoot;
        uint64 createdAt;
        bool exists;
        bool commitmentLocked;
        bool participantRootLocked;
        bool resultPublished;
    }

    struct Attestation {
        bytes32 eventId;
        bytes32 nullifier;
        address recipient;
        uint32 maxTickets;
        uint64 expiry;
        uint64 nonce;
    }

    address public owner;
    mapping(address => bool) public authorizedWriters;
    mapping(address => bool) public authorizedAttesters;
    mapping(bytes32 => EventProof) private events;
    // eventId => nullifier => used
    mapping(bytes32 => mapping(bytes32 => bool)) public usedNullifiers;
    // attester => nonce => revoked/used (optional replay protection per attester+event+nullifier)
    mapping(address => mapping(uint64 => bool)) public usedAttesterNonces;

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event WriterUpdated(address indexed writer, bool allowed);
    event AttesterUpdated(address indexed attester, bool allowed);
    event EventRegistered(bytes32 indexed eventId, address indexed creator, bytes32 configHash);
    event LotteryCommitted(bytes32 indexed eventId, bytes32 seedCommitment);
    event ParticipantRootLocked(bytes32 indexed eventId, bytes32 merkleRoot);
    event ResultRootPublished(bytes32 indexed eventId, bytes32 resultRoot);
    event ParticipationAttested(
        bytes32 indexed eventId,
        bytes32 indexed nullifier,
        address indexed recipient,
        address attester,
        uint32 maxTickets
    );

    error Unauthorized();
    error InvalidHash();
    error InvalidAddress();
    error EventAlreadyExists(bytes32 eventId);
    error EventNotFound(bytes32 eventId);
    error CommitmentAlreadyLocked(bytes32 eventId);
    error ParticipantRootAlreadyLocked(bytes32 eventId);
    error PrerequisitesNotLocked(bytes32 eventId);
    error ResultAlreadyPublished(bytes32 eventId);
    error AttestationExpired(uint64 expiry, uint64 currentTimestamp);
    error NullifierAlreadyUsed(bytes32 eventId, bytes32 nullifier);
    error NonceAlreadyUsed(address attester, uint64 nonce);
    error UnauthorizedAttester(address recovered);
    error InvalidSignature();

    constructor() {
        owner = msg.sender;
        emit OwnershipTransferred(address(0), msg.sender);
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier onlyEventOperator(bytes32 eventId) {
        EventProof storage ep = events[eventId];
        if (!ep.exists) revert EventNotFound(eventId);
        if (msg.sender != ep.creator && msg.sender != owner && !authorizedWriters[msg.sender]) {
            revert Unauthorized();
        }
        _;
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert InvalidAddress();
        address prev = owner;
        owner = newOwner;
        emit OwnershipTransferred(prev, newOwner);
    }

    function setAuthorizedWriter(address writer, bool allowed) external onlyOwner {
        if (writer == address(0)) revert InvalidAddress();
        authorizedWriters[writer] = allowed;
        emit WriterUpdated(writer, allowed);
    }

    function setAuthorizedAttester(address attester, bool allowed) external onlyOwner {
        if (attester == address(0)) revert InvalidAddress();
        authorizedAttesters[attester] = allowed;
        emit AttesterUpdated(attester, allowed);
    }

    function registerEvent(bytes32 eventId, bytes32 configHash) external {
        if (eventId == bytes32(0) || configHash == bytes32(0)) revert InvalidHash();
        if (events[eventId].exists) revert EventAlreadyExists(eventId);

        events[eventId] = EventProof({
            creator: msg.sender,
            configHash: configHash,
            seedCommitment: bytes32(0),
            participantRoot: bytes32(0),
            resultRoot: bytes32(0),
            createdAt: uint64(block.timestamp),
            exists: true,
            commitmentLocked: false,
            participantRootLocked: false,
            resultPublished: false
        });

        emit EventRegistered(eventId, msg.sender, configHash);
    }

    function commitLottery(bytes32 eventId, bytes32 seedCommitment) external onlyEventOperator(eventId) {
        if (seedCommitment == bytes32(0)) revert InvalidHash();
        EventProof storage ep = events[eventId];
        if (ep.commitmentLocked) revert CommitmentAlreadyLocked(eventId);

        ep.seedCommitment = seedCommitment;
        ep.commitmentLocked = true;

        emit LotteryCommitted(eventId, seedCommitment);
    }

    function setParticipantRoot(bytes32 eventId, bytes32 merkleRoot) external onlyEventOperator(eventId) {
        if (merkleRoot == bytes32(0)) revert InvalidHash();
        EventProof storage ep = events[eventId];
        if (ep.participantRootLocked) revert ParticipantRootAlreadyLocked(eventId);

        ep.participantRoot = merkleRoot;
        ep.participantRootLocked = true;

        emit ParticipantRootLocked(eventId, merkleRoot);
    }

    function publishResultRoot(bytes32 eventId, bytes32 resultRoot) external onlyEventOperator(eventId) {
        if (resultRoot == bytes32(0)) revert InvalidHash();
        EventProof storage ep = events[eventId];
        if (!ep.commitmentLocked || !ep.participantRootLocked) revert PrerequisitesNotLocked(eventId);
        if (ep.resultPublished) revert ResultAlreadyPublished(eventId);

        ep.resultRoot = resultRoot;
        ep.resultPublished = true;

        emit ResultRootPublished(eventId, resultRoot);
    }

    function getEventProofData(bytes32 eventId)
        external
        view
        returns (
            address creator,
            bytes32 configHash,
            bytes32 seedCommitment,
            bytes32 participantRoot,
            bytes32 resultRoot,
            uint64 createdAt,
            bool commitmentLocked,
            bool participantRootLocked,
            bool resultPublished
        )
    {
        EventProof storage ep = events[eventId];
        if (!ep.exists) revert EventNotFound(eventId);
        return (
            ep.creator,
            ep.configHash,
            ep.seedCommitment,
            ep.participantRoot,
            ep.resultRoot,
            ep.createdAt,
            ep.commitmentLocked,
            ep.participantRootLocked,
            ep.resultPublished
        );
    }

    /**
     * @notice Path B fallback: Verify backend-issued ME ID pseudonymous attestation
     *         and consume a one-time per-event nullifier on-chain.
     */
    function consumeAttestation(Attestation calldata att, bytes calldata signature) external {
        if (!events[att.eventId].exists) revert EventNotFound(att.eventId);
        if (att.nullifier == bytes32(0)) revert InvalidHash();
        if (att.recipient == address(0)) revert InvalidAddress();
        if (block.timestamp > att.expiry) {
            revert AttestationExpired(att.expiry, uint64(block.timestamp));
        }
        if (usedNullifiers[att.eventId][att.nullifier]) {
            revert NullifierAlreadyUsed(att.eventId, att.nullifier);
        }

        bytes32 messageHash = getAttestationMessageHash(att);
        bytes32 ethSignedHash = keccak256(
            abi.encodePacked("\x19Ethereum Signed Message:\n32", messageHash)
        );
        address signer = recoverSigner(ethSignedHash, signature);

        if (!authorizedAttesters[signer]) revert UnauthorizedAttester(signer);
        if (usedAttesterNonces[signer][att.nonce]) revert NonceAlreadyUsed(signer, att.nonce);

        usedNullifiers[att.eventId][att.nullifier] = true;
        usedAttesterNonces[signer][att.nonce] = true;

        emit ParticipationAttested(att.eventId, att.nullifier, att.recipient, signer, att.maxTickets);
    }

    function getAttestationMessageHash(Attestation calldata att) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                block.chainid,
                address(this),
                att.eventId,
                att.nullifier,
                att.recipient,
                att.maxTickets,
                att.expiry,
                att.nonce
            )
        );
    }

    function recoverSigner(bytes32 ethSignedHash, bytes calldata sig) internal pure returns (address) {
        if (sig.length != 65) revert InvalidSignature();
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(sig.offset)
            s := calldataload(add(sig.offset, 32))
            v := byte(0, calldataload(add(sig.offset, 64)))
        }
        if (v < 27) v += 27;
        if (v != 27 && v != 28) revert InvalidSignature();
        if (uint256(s) > 0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0) {
            revert InvalidSignature();
        }
        address signer = ecrecover(ethSignedHash, v, r, s);
        if (signer == address(0)) revert InvalidSignature();
        return signer;
    }
}
