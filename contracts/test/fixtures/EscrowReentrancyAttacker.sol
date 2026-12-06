// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title EscrowReentrancyAttacker (test fixture only, never deployed to a network)
 * @notice Registers in FairDropEscrow as a contract account, then tries to re-enter the
 *         escrow from its receive() hook with arbitrary calldata (e.g. claimRefund again).
 *         The reentrant call's failure is swallowed so the test can observe whether the
 *         outer payout still happened exactly once.
 */
contract EscrowReentrancyAttacker {
    address public immutable escrow;
    bytes public reentryData;
    uint256 public reentryAttempts;
    bool public reentrySucceeded;

    constructor(address escrow_) {
        escrow = escrow_;
    }

    function setReentryData(bytes calldata data) external {
        reentryData = data;
    }

    /// @notice Forward a call (with value) to the escrow, e.g. register / claimRefund / withdraw.
    function exec(bytes calldata data) external payable {
        (bool ok, bytes memory ret) = escrow.call{value: msg.value}(data);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    receive() external payable {
        if (reentryAttempts == 0 && reentryData.length > 0) {
            reentryAttempts = 1;
            (bool ok, ) = escrow.call(reentryData);
            reentrySucceeded = ok;
        }
    }
}
