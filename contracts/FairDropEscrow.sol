// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/**
 * @title FairDropEscrow (v1)
 * @notice Native-MEC escrow for participant deposits and organizer bonds
 *         (docs/SPEC_DEPOSIT_BOND.md §2-§4, §8).
 *
 * Lifecycle of one event:
 *   createEvent (organizer locks bond)
 *     -> register (participant locks deposit; EIP-712 attester signature required)
 *     -> setWinners (batched) -> finalizeResults (bond returned to organizer)
 *          -> losers claimRefund
 *          -> winners checkIn (deposit refunded)
 *          -> after eventEnd: settleNoShows (unattended winner deposits forfeited)
 *               -> TO_ORGANIZER: pool credited to organizer
 *               -> TO_ATTENDEES: each attended winner claimAttendeeBonus (equal share)
 *     -> or, if results are not finalized by revealDeadline: cancelMissingReveal
 *          -> every registrant claimRefund = deposit + equal share of the slashed bond
 *
 * Payment model:
 *   - claimRefund / claimAttendeeBonus send MEC directly to the registered account
 *     (anyone may trigger them; the funds can only go to the registered account).
 *   - Operator/system-triggered payouts (checkIn refund, returned bond, TO_ORGANIZER
 *     no-show pool) are credited to `pendingWithdrawals` and pulled via `withdraw()`,
 *     so a reverting receiver can never block check-in or settlement.
 *   - Integer-division remainders ("dust") from bond splits and attendee-bonus splits
 *     accumulate in `platformDust`; DEFAULT_ADMIN_ROLE can withdraw it.
 *
 * Privacy: only bytes32 identifiers (eventId, per-event ME ID nullifier) and addresses
 * are stored. No personal data ever goes on-chain.
 *
 * Compiled with evmVersion "paris" (ME EVM does not support PUSH0 / Shanghai+ opcodes);
 * uses the storage-based ReentrancyGuard (not the transient-storage variant).
 */
contract FairDropEscrow is AccessControl, EIP712, ReentrancyGuard {
    bytes32 public constant OPERATOR_ROLE = keccak256("OPERATOR_ROLE");
    bytes32 public constant ATTESTER_ROLE = keccak256("ATTESTER_ROLE");

    bytes32 public constant REGISTRATION_TYPEHASH =
        keccak256("Registration(bytes32 eventId,bytes32 nullifier,address account,uint64 expiry)");

    enum NoShowPolicy {
        TO_ORGANIZER,
        TO_ATTENDEES
    }

    enum EventStatus {
        NONE,
        OPEN,
        FINALIZED,
        CANCELLED
    }

    enum RefundReason {
        NOT_SELECTED,
        ATTENDED,
        MISSING_REVEAL
    }

    struct EventInfo {
        address organizer;
        uint64 revealDeadline;
        NoShowPolicy policy;
        EventStatus status;
        bool noShowsSettled;
        uint64 eventEnd;
        uint32 registeredCount;
        uint32 winnerCount;
        uint32 attendedCount;
        uint256 deposit;
        uint256 bond;
        // Set by cancelMissingReveal: slashed bond share paid with each refund.
        uint256 bondSharePerRegistrant;
        // Set by settleNoShows under TO_ATTENDEES: bonus claimable per attended winner.
        uint256 attendeeBonus;
    }

    struct Registration {
        address account;
        bool registered;
        bool winner;
        bool attended;
        bool depositSettled;
        bool bonusClaimed;
    }

    mapping(bytes32 => EventInfo) private _events;
    // eventId => nullifier => registration
    mapping(bytes32 => mapping(bytes32 => Registration)) private _registrations;

    mapping(address => uint256) public pendingWithdrawals;
    uint256 public platformDust;

    event EventCreated(
        bytes32 indexed eventId,
        address indexed organizer,
        uint256 deposit,
        uint256 bond,
        uint64 revealDeadline,
        uint64 eventEnd,
        NoShowPolicy policy
    );
    event Registered(
        bytes32 indexed eventId,
        bytes32 indexed nullifier,
        address indexed account,
        address attester,
        uint256 deposit
    );
    event WinnerSelected(bytes32 indexed eventId, bytes32 indexed nullifier);
    event ResultsFinalized(bytes32 indexed eventId, uint32 winnerCount, uint32 registeredCount);
    event BondReturned(bytes32 indexed eventId, address indexed organizer, uint256 amount);
    event DepositRefunded(
        bytes32 indexed eventId,
        bytes32 indexed nullifier,
        address indexed account,
        uint256 deposit,
        uint256 bonus,
        RefundReason reason
    );
    event CheckedIn(bytes32 indexed eventId, bytes32 indexed nullifier, address indexed account);
    event EventCancelled(
        bytes32 indexed eventId,
        uint256 slashedBond,
        uint256 sharePerRegistrant,
        uint256 dust
    );
    event NoShowsSettled(
        bytes32 indexed eventId,
        NoShowPolicy policy,
        uint32 noShowCount,
        uint256 forfeitedTotal,
        uint256 perAttendeeBonus,
        uint256 dust,
        address organizerCredited
    );
    event AttendeeBonusClaimed(
        bytes32 indexed eventId,
        bytes32 indexed nullifier,
        address indexed account,
        uint256 amount
    );
    event Withdrawn(address indexed account, uint256 amount);
    event PlatformDustWithdrawn(address indexed to, uint256 amount);

    error InvalidEventId();
    error InvalidSchedule();
    error EventAlreadyExists(bytes32 eventId);
    error EventNotFound(bytes32 eventId);
    error WrongStatus(bytes32 eventId, EventStatus status);
    error Unauthorized();
    error WrongDepositAmount(uint256 expected, uint256 received);
    error InvalidNullifier();
    error SignatureExpired(uint64 expiry, uint256 nowTs);
    error UnauthorizedAttester(address recovered);
    error NullifierAlreadyRegistered(bytes32 eventId, bytes32 nullifier);
    error NotRegistered(bytes32 eventId, bytes32 nullifier);
    error RegistrationClosed(bytes32 eventId);
    error RevealDeadlinePassed(bytes32 eventId);
    error RevealNotOverdue(bytes32 eventId);
    error EventNotEnded(bytes32 eventId);
    error AlreadySettled(bytes32 eventId);
    error NotEligible(bytes32 eventId, bytes32 nullifier);
    error AlreadyCheckedIn(bytes32 eventId, bytes32 nullifier);
    error AlreadyClaimed(bytes32 eventId, bytes32 nullifier);
    error NothingToWithdraw();
    error TransferFailed();

    constructor() EIP712("FairDropEscrow", "1") {
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _grantRole(OPERATOR_ROLE, msg.sender);
    }

    // ---------------------------------------------------------------------
    // Organizer
    // ---------------------------------------------------------------------

    /**
     * @notice Create an event. msg.sender becomes the organizer and msg.value is the bond.
     * @param deposit Per-participant deposit in wei (0 disables deposits).
     * @param revealDeadline Results must be finalized at or before this timestamp.
     * @param eventEnd No-show settlement is possible strictly after this timestamp.
     */
    function createEvent(
        bytes32 eventId,
        uint256 deposit,
        uint64 revealDeadline,
        uint64 eventEnd,
        NoShowPolicy policy
    ) external payable {
        if (eventId == bytes32(0)) revert InvalidEventId();
        if (_events[eventId].status != EventStatus.NONE) revert EventAlreadyExists(eventId);
        if (revealDeadline <= block.timestamp || eventEnd < revealDeadline) revert InvalidSchedule();

        EventInfo storage ev = _events[eventId];
        ev.organizer = msg.sender;
        ev.revealDeadline = revealDeadline;
        ev.eventEnd = eventEnd;
        ev.policy = policy;
        ev.status = EventStatus.OPEN;
        ev.deposit = deposit;
        ev.bond = msg.value;

        emit EventCreated(eventId, msg.sender, deposit, msg.value, revealDeadline, eventEnd, policy);
    }

    /**
     * @notice Mark registered nullifiers as winners. Callable in batches by the organizer
     *         or OPERATOR_ROLE, at or before revealDeadline. Nullifiers that are already
     *         winners are skipped so a retried batch is harmless.
     */
    function setWinners(bytes32 eventId, bytes32[] calldata nullifiers) external {
        EventInfo storage ev = _openEventBeforeDeadline(eventId);
        _requireOrganizerOrOperator(ev);

        uint32 added;
        for (uint256 i = 0; i < nullifiers.length; i++) {
            Registration storage reg = _registrations[eventId][nullifiers[i]];
            if (!reg.registered) revert NotRegistered(eventId, nullifiers[i]);
            if (reg.winner) continue;
            reg.winner = true;
            added++;
            emit WinnerSelected(eventId, nullifiers[i]);
        }
        ev.winnerCount += added;
    }

    /**
     * @notice Freeze the winner list and return the bond to the organizer (credited to
     *         pendingWithdrawals). Must happen at or before revealDeadline.
     */
    function finalizeResults(bytes32 eventId) external {
        EventInfo storage ev = _openEventBeforeDeadline(eventId);
        _requireOrganizerOrOperator(ev);

        ev.status = EventStatus.FINALIZED;
        uint256 bond = ev.bond;
        if (bond > 0) {
            pendingWithdrawals[ev.organizer] += bond;
        }
        emit ResultsFinalized(eventId, ev.winnerCount, ev.registeredCount);
        emit BondReturned(eventId, ev.organizer, bond);
    }

    // ---------------------------------------------------------------------
    // Participants
    // ---------------------------------------------------------------------

    /**
     * @notice Register for an event by locking exactly `deposit` wei. The platform attester
     *         signs EIP-712 Registration(eventId, nullifier, account = msg.sender, expiry).
     *         Each nullifier can register once per event.
     */
    function register(
        bytes32 eventId,
        bytes32 nullifier,
        uint64 expiry,
        bytes calldata attesterSig
    ) external payable nonReentrant {
        EventInfo storage ev = _events[eventId];
        if (ev.status == EventStatus.NONE) revert EventNotFound(eventId);
        if (ev.status != EventStatus.OPEN) revert RegistrationClosed(eventId);
        if (block.timestamp > ev.revealDeadline) revert RegistrationClosed(eventId);
        if (nullifier == bytes32(0)) revert InvalidNullifier();
        if (msg.value != ev.deposit) revert WrongDepositAmount(ev.deposit, msg.value);
        if (block.timestamp > expiry) revert SignatureExpired(expiry, block.timestamp);

        Registration storage reg = _registrations[eventId][nullifier];
        if (reg.registered) revert NullifierAlreadyRegistered(eventId, nullifier);

        address signer = ECDSA.recover(
            _hashTypedDataV4(hashRegistration(eventId, nullifier, msg.sender, expiry)),
            attesterSig
        );
        if (!hasRole(ATTESTER_ROLE, signer)) revert UnauthorizedAttester(signer);

        reg.account = msg.sender;
        reg.registered = true;
        ev.registeredCount += 1;

        emit Registered(eventId, nullifier, msg.sender, signer, msg.value);
    }

    /**
     * @notice Refund a deposit to the registered account.
     *         - After finalizeResults: only non-winners (reason NOT_SELECTED).
     *         - After cancelMissingReveal: every registrant, plus an equal share of the
     *           slashed bond (reason MISSING_REVEAL).
     *         Each registration can be settled once. Anyone may call; funds always go to
     *         the registered account.
     */
    function claimRefund(bytes32 eventId, bytes32 nullifier) external nonReentrant {
        EventInfo storage ev = _requireEvent(eventId);
        Registration storage reg = _registrations[eventId][nullifier];
        if (!reg.registered) revert NotRegistered(eventId, nullifier);
        if (reg.depositSettled) revert AlreadyClaimed(eventId, nullifier);

        uint256 bonus;
        RefundReason reason;
        if (ev.status == EventStatus.FINALIZED) {
            if (reg.winner) revert NotEligible(eventId, nullifier);
            reason = RefundReason.NOT_SELECTED;
        } else if (ev.status == EventStatus.CANCELLED) {
            bonus = ev.bondSharePerRegistrant;
            reason = RefundReason.MISSING_REVEAL;
        } else {
            revert WrongStatus(eventId, ev.status);
        }

        reg.depositSettled = true;
        uint256 deposit = ev.deposit;
        address account = reg.account;
        emit DepositRefunded(eventId, nullifier, account, deposit, bonus, reason);
        _send(account, deposit + bonus);
    }

    /**
     * @notice Claim the equal share of forfeited no-show deposits (TO_ATTENDEES policy only,
     *         after settleNoShows). Only attended winners are eligible; once per registration.
     */
    function claimAttendeeBonus(bytes32 eventId, bytes32 nullifier) external nonReentrant {
        EventInfo storage ev = _requireEvent(eventId);
        Registration storage reg = _registrations[eventId][nullifier];
        if (!reg.registered) revert NotRegistered(eventId, nullifier);
        if (!ev.noShowsSettled || ev.policy != NoShowPolicy.TO_ATTENDEES || !reg.attended) {
            revert NotEligible(eventId, nullifier);
        }
        if (reg.bonusClaimed) revert AlreadyClaimed(eventId, nullifier);

        reg.bonusClaimed = true;
        uint256 amount = ev.attendeeBonus;
        address account = reg.account;
        emit AttendeeBonusClaimed(eventId, nullifier, account, amount);
        _send(account, amount);
    }

    /// @notice Pull MEC credited to msg.sender (returned bonds, check-in refunds, no-show pools).
    function withdraw() external nonReentrant {
        uint256 amount = pendingWithdrawals[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        pendingWithdrawals[msg.sender] = 0;
        emit Withdrawn(msg.sender, amount);
        _send(msg.sender, amount);
    }

    // ---------------------------------------------------------------------
    // Operator
    // ---------------------------------------------------------------------

    /**
     * @notice Record venue check-in of a winner and refund the deposit (credited to the
     *         account's pendingWithdrawals). A second call reverts with AlreadyCheckedIn, so
     *         a deposit can never be refunded twice; backends may treat that error as success.
     */
    function checkIn(bytes32 eventId, bytes32 nullifier) external onlyRole(OPERATOR_ROLE) {
        EventInfo storage ev = _requireEvent(eventId);
        if (ev.status != EventStatus.FINALIZED) revert WrongStatus(eventId, ev.status);
        if (ev.noShowsSettled) revert AlreadySettled(eventId);
        Registration storage reg = _registrations[eventId][nullifier];
        if (!reg.registered) revert NotRegistered(eventId, nullifier);
        if (!reg.winner) revert NotEligible(eventId, nullifier);
        if (reg.attended) revert AlreadyCheckedIn(eventId, nullifier);

        reg.attended = true;
        reg.depositSettled = true;
        ev.attendedCount += 1;
        uint256 deposit = ev.deposit;
        if (deposit > 0) {
            pendingWithdrawals[reg.account] += deposit;
        }
        emit CheckedIn(eventId, nullifier, reg.account);
        emit DepositRefunded(eventId, nullifier, reg.account, deposit, 0, RefundReason.ATTENDED);
    }

    // ---------------------------------------------------------------------
    // Permissionless settlement
    // ---------------------------------------------------------------------

    /**
     * @notice Cancel an event whose results were not finalized by revealDeadline. Anyone may
     *         call strictly after revealDeadline. The bond is slashed and split equally among
     *         registrants (paid out with claimRefund); the remainder (or the whole bond if
     *         nobody registered) goes to platformDust.
     */
    function cancelMissingReveal(bytes32 eventId) external {
        EventInfo storage ev = _requireEvent(eventId);
        if (ev.status != EventStatus.OPEN) revert WrongStatus(eventId, ev.status);
        if (block.timestamp <= ev.revealDeadline) revert RevealNotOverdue(eventId);

        ev.status = EventStatus.CANCELLED;
        uint256 bond = ev.bond;
        uint256 share;
        if (ev.registeredCount > 0) {
            share = bond / ev.registeredCount;
        }
        uint256 dust = bond - share * ev.registeredCount;
        ev.bondSharePerRegistrant = share;
        platformDust += dust;

        emit EventCancelled(eventId, bond, share, dust);
    }

    /**
     * @notice After eventEnd, forfeit the deposits of winners who never checked in.
     *         TO_ORGANIZER, or TO_ATTENDEES with zero attendees: pool credited to the organizer.
     *         TO_ATTENDEES: pool split equally among attended winners (claimAttendeeBonus);
     *         the remainder goes to platformDust.
     */
    function settleNoShows(bytes32 eventId) external {
        EventInfo storage ev = _requireEvent(eventId);
        if (ev.status != EventStatus.FINALIZED) revert WrongStatus(eventId, ev.status);
        if (block.timestamp <= ev.eventEnd) revert EventNotEnded(eventId);
        if (ev.noShowsSettled) revert AlreadySettled(eventId);

        ev.noShowsSettled = true;
        uint32 noShowCount = ev.winnerCount - ev.attendedCount;
        uint256 pool = uint256(noShowCount) * ev.deposit;
        uint256 perAttendee;
        uint256 dust;
        address organizerCredited;

        if (ev.policy == NoShowPolicy.TO_ATTENDEES && ev.attendedCount > 0) {
            perAttendee = pool / ev.attendedCount;
            dust = pool - perAttendee * ev.attendedCount;
            ev.attendeeBonus = perAttendee;
            platformDust += dust;
        } else {
            organizerCredited = ev.organizer;
            if (pool > 0) {
                pendingWithdrawals[organizerCredited] += pool;
            }
        }

        emit NoShowsSettled(eventId, ev.policy, noShowCount, pool, perAttendee, dust, organizerCredited);
    }

    // ---------------------------------------------------------------------
    // Admin
    // ---------------------------------------------------------------------

    /// @notice Withdraw accumulated rounding dust and slashed bonds with no registrants.
    function withdrawPlatformDust(address to) external onlyRole(DEFAULT_ADMIN_ROLE) nonReentrant {
        uint256 amount = platformDust;
        if (amount == 0) revert NothingToWithdraw();
        platformDust = 0;
        emit PlatformDustWithdrawn(to, amount);
        _send(to, amount);
    }

    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------

    function getEventInfo(bytes32 eventId) external view returns (EventInfo memory) {
        return _events[eventId];
    }

    function getRegistration(bytes32 eventId, bytes32 nullifier)
        external
        view
        returns (Registration memory)
    {
        return _registrations[eventId][nullifier];
    }

    function hashRegistration(
        bytes32 eventId,
        bytes32 nullifier,
        address account,
        uint64 expiry
    ) public pure returns (bytes32) {
        return keccak256(abi.encode(REGISTRATION_TYPEHASH, eventId, nullifier, account, expiry));
    }

    function getRegistrationDigest(
        bytes32 eventId,
        bytes32 nullifier,
        address account,
        uint64 expiry
    ) external view returns (bytes32) {
        return _hashTypedDataV4(hashRegistration(eventId, nullifier, account, expiry));
    }

    // ---------------------------------------------------------------------
    // Internal
    // ---------------------------------------------------------------------

    function _requireEvent(bytes32 eventId) private view returns (EventInfo storage ev) {
        ev = _events[eventId];
        if (ev.status == EventStatus.NONE) revert EventNotFound(eventId);
    }

    function _openEventBeforeDeadline(bytes32 eventId) private view returns (EventInfo storage ev) {
        ev = _requireEvent(eventId);
        if (ev.status != EventStatus.OPEN) revert WrongStatus(eventId, ev.status);
        if (block.timestamp > ev.revealDeadline) revert RevealDeadlinePassed(eventId);
    }

    function _requireOrganizerOrOperator(EventInfo storage ev) private view {
        if (msg.sender != ev.organizer && !hasRole(OPERATOR_ROLE, msg.sender)) {
            revert Unauthorized();
        }
    }

    function _send(address to, uint256 amount) private {
        if (amount == 0) return;
        (bool ok, ) = payable(to).call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}
