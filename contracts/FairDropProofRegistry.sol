// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/**
 * @title FairDropProofRegistry (v1)
 * @notice On-chain proof registry, batch record anchor, and EIP-712 attester-based
 *         one-time nullifier guard for FairDrop v2.0.
 * @dev Stores only cryptographic hashes (bytes32) and pseudonymous nullifiers.
 *      Never store raw DID, PII, email, phone, or QR tokens on-chain.
 *
 *      Attester revocation policy (PRD §24.4):
 *      Revoking ATTESTER_ROLE via revokeRole(ATTESTER_ROLE, attester) takes effect
 *      immediately on-chain. Any subsequent consumeAttestation() call signed by the
 *      revoked attester will revert with UnauthorizedAttester, even if expiresAt has
 *      not yet elapsed.
 */
contract FairDropProofRegistry is AccessControl, EIP712, ReentrancyGuard {
    bytes32 public constant EVENT_WRITER_ROLE = keccak256("EVENT_WRITER_ROLE");
    bytes32 public constant ATTESTER_ROLE = keccak256("ATTESTER_ROLE");

    bytes32 public constant ATTESTATION_TYPEHASH =
        keccak256(
            "Attestation(bytes32 eventId,bytes32 participantNullifier,address subjectAddress,bytes32 purpose,uint32 maxTickets,uint64 issuedAt,uint64 expiresAt,uint64 nonce,uint16 schemaVersion)"
        );

    struct EventProof {
        address creator;
        bytes32 configHash;
        bytes32 seedCommitment;
        bytes32 participantRoot;
        bytes32 resultRoot;
        uint64 createdAt;
        uint64 registrationOpensAt;
        uint64 registrationClosesAt;
        bool exists;
        bool commitmentLocked;
        bool participantRootLocked;
        bool resultPublished;
    }

    struct Attestation {
        bytes32 eventId;
        bytes32 participantNullifier;
        address subjectAddress;
        bytes32 purpose;
        uint32 maxTickets;
        uint64 issuedAt;
        uint64 expiresAt;
        uint64 nonce;
        uint16 schemaVersion;
    }

    mapping(bytes32 => EventProof) private events;
    // eventId => nullifier => used
    mapping(bytes32 => mapping(bytes32 => bool)) public usedNullifiers;
    // attester => nonce => used
    mapping(address => mapping(uint64 => bool)) public usedAttesterNonces;
    // eventId => recordType => latest anchored hash
    mapping(bytes32 => mapping(bytes32 => bytes32)) public anchoredRecords;

    event EventRegistered(
        bytes32 indexed eventId,
        address indexed creator,
        bytes32 configHash,
        uint64 registrationOpensAt,
        uint64 registrationClosesAt
    );
    event LotteryCommitted(bytes32 indexed eventId, bytes32 seedCommitment);
    event ParticipantRootLocked(bytes32 indexed eventId, bytes32 merkleRoot);
    event ResultRootPublished(bytes32 indexed eventId, bytes32 resultRoot);
    event RecordAnchored(
        bytes32 indexed eventId,
        bytes32 indexed recordType,
        bytes32 dataHash,
        address indexed operator
    );
    event ParticipationAttested(
        bytes32 indexed eventId,
        bytes32 indexed participantNullifier,
        address indexed subjectAddress,
        address attester,
        bytes32 purpose,
        uint32 maxTickets,
        uint16 schemaVersion
    );

    error Unauthorized();
    error InvalidHash();
    error InvalidAddress();
    error InvalidRegistrationWindow(uint64 opensAt, uint64 closesAt);
    error InvalidMaxTickets();
    error EventAlreadyExists(bytes32 eventId);
    error EventNotFound(bytes32 eventId);
    error RegistrationNotOpen(bytes32 eventId, uint64 currentTimestamp, uint64 opensAt, uint64 closesAt);
    error CommitmentAlreadyLocked(bytes32 eventId);
    error ParticipantRootAlreadyLocked(bytes32 eventId);
    error PrerequisitesNotLocked(bytes32 eventId);
    error ResultAlreadyPublished(bytes32 eventId);
    error AttestationExpired(uint64 expiresAt, uint64 currentTimestamp);
    error AttestationNotYetValid(uint64 issuedAt, uint64 currentTimestamp);
    error NullifierAlreadyUsed(bytes32 eventId, bytes32 participantNullifier);
    error NonceAlreadyUsed(address attester, uint64 nonce);
    error UnauthorizedAttester(address recovered);

    constructor() EIP712("FairDropProofRegistry", "1") {
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
    }

    modifier onlyEventOperator(bytes32 eventId) {
        EventProof storage ep = events[eventId];
        if (!ep.exists) revert EventNotFound(eventId);
        if (
            msg.sender != ep.creator &&
            !hasRole(DEFAULT_ADMIN_ROLE, msg.sender) &&
            !hasRole(EVENT_WRITER_ROLE, msg.sender)
        ) {
            revert Unauthorized();
        }
        _;
    }

    function registerEvent(
        bytes32 eventId,
        bytes32 configHash,
        uint64 registrationOpensAt,
        uint64 registrationClosesAt
    ) external {
        if (eventId == bytes32(0) || configHash == bytes32(0)) revert InvalidHash();
        if (registrationClosesAt <= registrationOpensAt) {
            revert InvalidRegistrationWindow(registrationOpensAt, registrationClosesAt);
        }
        if (events[eventId].exists) revert EventAlreadyExists(eventId);

        events[eventId] = EventProof({
            creator: msg.sender,
            configHash: configHash,
            seedCommitment: bytes32(0),
            participantRoot: bytes32(0),
            resultRoot: bytes32(0),
            createdAt: uint64(block.timestamp),
            registrationOpensAt: registrationOpensAt,
            registrationClosesAt: registrationClosesAt,
            exists: true,
            commitmentLocked: false,
            participantRootLocked: false,
            resultPublished: false
        });

        emit EventRegistered(
            eventId,
            msg.sender,
            configHash,
            registrationOpensAt,
            registrationClosesAt
        );
    }

    function commitLottery(bytes32 eventId, bytes32 seedCommitment)
        external
        onlyEventOperator(eventId)
    {
        if (seedCommitment == bytes32(0)) revert InvalidHash();
        EventProof storage ep = events[eventId];
        if (ep.commitmentLocked) revert CommitmentAlreadyLocked(eventId);

        ep.seedCommitment = seedCommitment;
        ep.commitmentLocked = true;

        emit LotteryCommitted(eventId, seedCommitment);
    }

    function setParticipantRoot(bytes32 eventId, bytes32 merkleRoot)
        external
        onlyEventOperator(eventId)
    {
        if (merkleRoot == bytes32(0)) revert InvalidHash();
        EventProof storage ep = events[eventId];
        if (ep.participantRootLocked) revert ParticipantRootAlreadyLocked(eventId);

        ep.participantRoot = merkleRoot;
        ep.participantRootLocked = true;

        emit ParticipantRootLocked(eventId, merkleRoot);
    }

    function publishResultRoot(bytes32 eventId, bytes32 resultRoot)
        external
        onlyEventOperator(eventId)
    {
        if (resultRoot == bytes32(0)) revert InvalidHash();
        EventProof storage ep = events[eventId];
        if (!ep.commitmentLocked || !ep.participantRootLocked) {
            revert PrerequisitesNotLocked(eventId);
        }
        if (ep.resultPublished) revert ResultAlreadyPublished(eventId);

        ep.resultRoot = resultRoot;
        ep.resultPublished = true;

        emit ResultRootPublished(eventId, resultRoot);
    }

    /**
     * @notice Anchor generic batch hashes such as FastPass queue sequence roots
     *         or ticket status summaries (PRD §7.3, §15.5).
     */
    function anchorRecord(
        bytes32 eventId,
        bytes32 recordType,
        bytes32 dataHash
    ) external onlyEventOperator(eventId) {
        if (recordType == bytes32(0) || dataHash == bytes32(0)) revert InvalidHash();
        anchoredRecords[eventId][recordType] = dataHash;
        emit RecordAnchored(eventId, recordType, dataHash, msg.sender);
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
            uint64 registrationOpensAt,
            uint64 registrationClosesAt,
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
            ep.registrationOpensAt,
            ep.registrationClosesAt,
            ep.commitmentLocked,
            ep.participantRootLocked,
            ep.resultPublished
        );
    }

    function hashAttestation(Attestation calldata att) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                ATTESTATION_TYPEHASH,
                att.eventId,
                att.participantNullifier,
                att.subjectAddress,
                att.purpose,
                att.maxTickets,
                att.issuedAt,
                att.expiresAt,
                att.nonce,
                att.schemaVersion
            )
        );
    }

    function getAttestationDigest(Attestation calldata att) external view returns (bytes32) {
        return _hashTypedDataV4(hashAttestation(att));
    }

    /**
     * @notice Verify EIP-712 attester signature and consume a one-time per-event nullifier.
     */
    function consumeAttestation(Attestation calldata att, bytes calldata signature)
        external
        nonReentrant
    {
        EventProof storage ep = events[att.eventId];
        if (!ep.exists) revert EventNotFound(att.eventId);

        uint64 nowTs = uint64(block.timestamp);
        if (nowTs < ep.registrationOpensAt || nowTs > ep.registrationClosesAt) {
            revert RegistrationNotOpen(
                att.eventId,
                nowTs,
                ep.registrationOpensAt,
                ep.registrationClosesAt
            );
        }

        if (att.participantNullifier == bytes32(0) || att.purpose == bytes32(0)) {
            revert InvalidHash();
        }
        if (att.subjectAddress == address(0)) revert InvalidAddress();
        if (att.maxTickets == 0) revert InvalidMaxTickets();
        if (nowTs < att.issuedAt) revert AttestationNotYetValid(att.issuedAt, nowTs);
        if (nowTs > att.expiresAt) revert AttestationExpired(att.expiresAt, nowTs);

        if (usedNullifiers[att.eventId][att.participantNullifier]) {
            revert NullifierAlreadyUsed(att.eventId, att.participantNullifier);
        }

        bytes32 digest = _hashTypedDataV4(hashAttestation(att));
        address signer = ECDSA.recover(digest, signature);

        if (!hasRole(ATTESTER_ROLE, signer)) revert UnauthorizedAttester(signer);
        if (usedAttesterNonces[signer][att.nonce]) revert NonceAlreadyUsed(signer, att.nonce);

        usedNullifiers[att.eventId][att.participantNullifier] = true;
        usedAttesterNonces[signer][att.nonce] = true;

        emit ParticipationAttested(
            att.eventId,
            att.participantNullifier,
            att.subjectAddress,
            signer,
            att.purpose,
            att.maxTickets,
            att.schemaVersion
        );
    }
}
