// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title UnguardedVault
/// @notice The baseline: a naive agent wallet vault with a session
///         key but no mandate enforcement. It exists so the adversary
///         eval can run the identical attack script against both
///         vaults and quote the difference. Do not use for real funds.
interface IERC20Minimal2 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

contract UnguardedVault {
    IERC20Minimal2 public immutable token;

    mapping(address => uint256) public balances;
    mapping(address => mapping(address => bool)) public sessions;

    event Funded(address indexed owner, uint256 amount);
    event SessionSet(address indexed owner, address indexed sessionKey, bool allowed);
    event Paid(address indexed owner, address indexed sessionKey, address indexed payee, bytes32 invoiceId, uint256 amount);

    error ZeroAmount();
    error InsufficientVaultBalance();
    error TransferFailed();
    error NotSession();

    constructor(address _token) {
        token = IERC20Minimal2(_token);
    }

    function fund(uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        if (!token.transferFrom(msg.sender, address(this), amount)) revert TransferFailed();
        balances[msg.sender] += amount;
        emit Funded(msg.sender, amount);
    }

    function setSession(address sessionKey, bool allowed) external {
        sessions[msg.sender][sessionKey] = allowed;
        emit SessionSet(msg.sender, sessionKey, allowed);
    }

    /// @notice Any session key can pay any amount to anyone, up to
    ///         the balance. No caps, no payee list, no replay guard.
    function pay(address owner, address payee, bytes32 invoiceId, uint256 amount) external returns (bool) {
        if (!sessions[owner][msg.sender]) revert NotSession();
        if (amount == 0) revert ZeroAmount();
        if (balances[owner] < amount) revert InsufficientVaultBalance();
        balances[owner] -= amount;
        if (!token.transfer(payee, amount)) revert TransferFailed();
        emit Paid(owner, msg.sender, payee, invoiceId, amount);
        return true;
    }
}
