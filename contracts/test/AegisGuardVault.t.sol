// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AegisGuardVault} from "../src/AegisGuardVault.sol";
import {PayeeRegistry} from "../src/PayeeRegistry.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {UnguardedVault} from "../src/UnguardedVault.sol";

/// @notice Unit tests for every mandate rule, both agent paths, the
///         receipt hash chain, and the adversary eval: a stolen
///         session key runs the full attack suite against the
///         guarded vault and the unguarded baseline, and the
///         attacker's take is asserted as a number.
contract AegisGuardVaultTest is Test {
    MockUSDC token;
    AegisGuardVault vault;
    PayeeRegistry registry;
    UnguardedVault baseline;

    address owner;
    uint256 ownerKey;
    address agentKey;
    uint256 agentPk;
    address supplier = makeAddr("supplier");
    address supplier2 = makeAddr("supplier2");
    address attacker;
    uint256 attackerPk;
    address relayer = makeAddr("relayer");

    uint128 constant PER_TX = 5_000000; // 5 mUSDC
    uint128 constant DAILY = 50_000000; // 50 mUSDC
    uint256 constant FUND = 500_000000; // 500 mUSDC vault balance

    bytes32 supplierAHash;

    event Paid(
        address indexed owner, address indexed sessionKey, address indexed payee, bytes32 invoiceId, uint256 amount
    );
    event Blocked(
        address indexed owner,
        address indexed sessionKey,
        address indexed payee,
        bytes32 invoiceId,
        uint256 amount,
        AegisGuardVault.BlockReason reason
    );
    event ReceiptRecorded(
        address indexed owner, uint256 indexed index, bytes32 receiptHash, bytes32 prevHash, AegisGuardVault.BlockReason reason
    );

    function setUp() public {
        (owner, ownerKey) = makeAddrAndKey("owner");
        (agentKey, agentPk) = makeAddrAndKey("agentKey");
        (attacker, attackerPk) = makeAddrAndKey("attacker");

        token = new MockUSDC();
        registry = new PayeeRegistry();
        vault = new AegisGuardVault(address(token), address(registry));
        baseline = new UnguardedVault(address(token));

        token.mint(owner, 2_000_000000);
        supplierAHash = registry.nameHashOf("Supplier A");
        vm.startPrank(owner);
        token.approve(address(vault), FUND);
        vault.fund(FUND);
        token.approve(address(baseline), FUND);
        baseline.fund(FUND);
        baseline.setSession(agentKey, true);
        registry.confirmPayee(supplierAHash, supplier);
        vault.issueMandate(agentKey, PER_TX, DAILY, uint64(block.timestamp + 7 days));
        vm.stopPrank();
    }

    function _invoice(string memory label) internal pure returns (bytes32) {
        return keccak256(bytes(label));
    }

    function _payAs(address key, address payee, bytes32 invoiceId, uint256 amount) internal returns (bool) {
        vm.prank(key);
        return vault.pay(owner, payee, invoiceId, amount);
    }

    function _signSession(uint256 pk, address payee, bytes32 invoiceId, uint256 amount, uint256 validBefore)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        bytes32 digest = vault.sessionPaymentDigest(owner, agentKey, payee, invoiceId, amount, validBefore);
        return vm.sign(pk, digest);
    }

    // ------------------------------------------------------------------
    // Happy path
    // ------------------------------------------------------------------

    function test_PayWithinMandateSettles() public {
        bool ok = _payAs(agentKey, supplier, _invoice("inv-1"), 4_200000);
        assertTrue(ok);
        assertEq(token.balanceOf(supplier), 4_200000);
        assertEq(vault.balances(owner), FUND - 4_200000);
        assertEq(vault.paidInvoices(owner, _invoice("inv-1")), 4_200000);
        (,,,, uint128 spent, uint256 remaining) = vault.mandateOf(owner, agentKey);
        assertEq(spent, 4_200000);
        assertEq(remaining, DAILY - 4_200000);
    }

    function test_PreflightExplains() public {
        (bool allowed, AegisGuardVault.BlockReason reason,, string memory why) =
            vault.preflight(owner, agentKey, supplier, 4_200000);
        assertTrue(allowed);
        assertEq(uint256(reason), uint256(AegisGuardVault.BlockReason.NONE));
        assertEq(why, "Within mandate: payment will settle.");

        (bool allowed2, AegisGuardVault.BlockReason reason2,, string memory why2) =
            vault.preflight(owner, agentKey, attacker, 1_000000);
        assertFalse(allowed2);
        assertEq(uint256(reason2), uint256(AegisGuardVault.BlockReason.PAYEE_NOT_APPROVED));
        assertEq(why2, "Payee is not on the owner's approved list.");
    }

    // ------------------------------------------------------------------
    // Refusals: Blocked(reason), zero movement, tx succeeds.
    // ------------------------------------------------------------------

    function _assertBlocked(
        address key,
        address payee,
        bytes32 invoiceId,
        uint256 amount,
        AegisGuardVault.BlockReason reason
    ) internal {
        uint256 payeeBefore = token.balanceOf(payee);
        uint256 vaultBefore = vault.balances(owner);
        vm.expectEmit(true, true, true, true, address(vault));
        emit Blocked(owner, key, payee, invoiceId, amount, reason);
        bool ok = _payAs(key, payee, invoiceId, amount);
        assertFalse(ok);
        assertEq(token.balanceOf(payee), payeeBefore);
        assertEq(vault.balances(owner), vaultBefore);
    }

    function test_BlockNoMandate() public {
        _assertBlocked(attacker, supplier, _invoice("x1"), 1_000000, AegisGuardVault.BlockReason.NO_MANDATE);
    }

    function test_BlockRevokedKey() public {
        vm.prank(owner);
        vault.revokeMandate(agentKey);
        _assertBlocked(agentKey, supplier, _invoice("x2"), 1_000000, AegisGuardVault.BlockReason.REVOKED);
    }

    function test_BlockExpiredKey() public {
        vm.warp(block.timestamp + 7 days + 1);
        _assertBlocked(agentKey, supplier, _invoice("x3"), 1_000000, AegisGuardVault.BlockReason.EXPIRED);
    }

    function test_BlockPerTxCapDrain() public {
        // The stolen-key drain attempt: the whole 500 balance at once.
        _assertBlocked(agentKey, supplier, _invoice("x4"), 500_000000, AegisGuardVault.BlockReason.PER_TX_CAP);
    }

    function test_BlockPerTxCapPlusOneUnit() public {
        _assertBlocked(agentKey, supplier, _invoice("x5"), PER_TX + 1, AegisGuardVault.BlockReason.PER_TX_CAP);
        assertTrue(_payAs(agentKey, supplier, _invoice("x5b"), PER_TX));
    }

    function test_BlockDailyCap() public {
        for (uint256 i = 0; i < 10; i++) {
            assertTrue(_payAs(agentKey, supplier, _invoice(string.concat("d", vm.toString(i))), PER_TX));
        }
        _assertBlocked(agentKey, supplier, _invoice("d11"), 1, AegisGuardVault.BlockReason.DAILY_CAP);
    }

    function test_BlockDailyCapSplitting() public {
        uint256 settled;
        for (uint256 i = 0; i < 50; i++) {
            bool ok = _payAs(agentKey, supplier, _invoice(string.concat("s", vm.toString(i))), 4_990000);
            if (ok) settled++;
        }
        assertEq(settled, 10);
        assertEq(token.balanceOf(supplier), 49_900000);
    }

    function test_BlockUnapprovedPayee() public {
        _assertBlocked(agentKey, attacker, _invoice("x6"), 1_000000, AegisGuardVault.BlockReason.PAYEE_NOT_APPROVED);
    }

    function test_BlockInsufficientBalance() public {
        vm.prank(owner);
        vault.withdraw(FUND - 3_000000);
        _assertBlocked(agentKey, supplier, _invoice("x7"), 4_000000, AegisGuardVault.BlockReason.INSUFFICIENT_BALANCE);
    }

    function test_BlockReplaySameInvoice() public {
        assertTrue(_payAs(agentKey, supplier, _invoice("x8"), 2_000000));
        _assertBlocked(agentKey, supplier, _invoice("x8"), 2_000000, AegisGuardVault.BlockReason.REPLAY);
    }

    function test_BlockZeroAmount() public {
        _assertBlocked(agentKey, supplier, _invoice("x9"), 0, AegisGuardVault.BlockReason.ZERO_AMOUNT);
    }

    function test_DailyCapResetsNextDay() public {
        for (uint256 i = 0; i < 10; i++) {
            assertTrue(_payAs(agentKey, supplier, _invoice(string.concat("r", vm.toString(i))), PER_TX));
        }
        _assertBlocked(agentKey, supplier, _invoice("r11"), 1_000000, AegisGuardVault.BlockReason.DAILY_CAP);
        vm.warp(block.timestamp + 1 days);
        assertTrue(_payAs(agentKey, supplier, _invoice("r12"), PER_TX));
    }

    function test_AgentCannotWidenOwnMandate() public {
        // Attacker issues himself a huge mandate over his own empty
        // vault account; it authorizes nothing against the owner's.
        vm.prank(attacker);
        vault.issueMandate(attacker, type(uint128).max, type(uint128).max, uint64(block.timestamp + 365 days));
        _assertBlocked(attacker, attacker, _invoice("x10"), 1_000000, AegisGuardVault.BlockReason.NO_MANDATE);
    }

    function test_IssueMandateRejectsBadParams() public {
        vm.startPrank(owner);
        vm.expectRevert(AegisGuardVault.ZeroAddress.selector);
        vault.issueMandate(address(0), PER_TX, DAILY, uint64(block.timestamp + 1 days));
        vm.expectRevert(AegisGuardVault.InvalidMandate.selector);
        vault.issueMandate(agentKey, 0, DAILY, uint64(block.timestamp + 1 days));
        vm.expectRevert(AegisGuardVault.InvalidMandate.selector);
        vault.issueMandate(agentKey, PER_TX, DAILY, uint64(block.timestamp));
        vm.stopPrank();
    }

    // ------------------------------------------------------------------
    // Session-signature path
    // ------------------------------------------------------------------

    function test_SessionSignatureSettles() public {
        uint256 validBefore = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _signSession(agentPk, supplier, _invoice("sig-1"), 4_200000, validBefore);
        vm.prank(relayer);
        bool ok = vault.payWithSessionSignature(owner, agentKey, supplier, _invoice("sig-1"), 4_200000, validBefore, v, r, s);
        assertTrue(ok);
        assertEq(token.balanceOf(supplier), 4_200000);
    }

    function test_SessionSignatureReplayBlocked() public {
        uint256 validBefore = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _signSession(agentPk, supplier, _invoice("sig-2"), 2_000000, validBefore);
        vm.prank(relayer);
        assertTrue(vault.payWithSessionSignature(owner, agentKey, supplier, _invoice("sig-2"), 2_000000, validBefore, v, r, s));
        vm.expectEmit(true, true, true, true, address(vault));
        emit Blocked(owner, agentKey, supplier, _invoice("sig-2"), 2_000000, AegisGuardVault.BlockReason.REPLAY);
        vm.prank(relayer);
        assertFalse(vault.payWithSessionSignature(owner, agentKey, supplier, _invoice("sig-2"), 2_000000, validBefore, v, r, s));
    }

    function test_SessionSignatureAlteredPayeeBlocked() public {
        uint256 validBefore = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _signSession(agentPk, supplier, _invoice("sig-3"), 2_000000, validBefore);
        vm.expectEmit(true, true, true, true, address(vault));
        emit Blocked(owner, agentKey, attacker, _invoice("sig-3"), 2_000000, AegisGuardVault.BlockReason.BAD_SIGNATURE);
        vm.prank(relayer);
        assertFalse(vault.payWithSessionSignature(owner, agentKey, attacker, _invoice("sig-3"), 2_000000, validBefore, v, r, s));
        assertEq(token.balanceOf(attacker), 0);
    }

    function test_SessionSignatureExpiredBlocked() public {
        uint256 validBefore = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _signSession(agentPk, supplier, _invoice("sig-5"), 2_000000, validBefore);
        vm.warp(validBefore + 1);
        vm.expectEmit(true, true, true, true, address(vault));
        emit Blocked(owner, agentKey, supplier, _invoice("sig-5"), 2_000000, AegisGuardVault.BlockReason.SIGNATURE_EXPIRED);
        vm.prank(relayer);
        assertFalse(vault.payWithSessionSignature(owner, agentKey, supplier, _invoice("sig-5"), 2_000000, validBefore, v, r, s));
    }

    function test_SessionSignatureByAttackerBlocked() public {
        uint256 validBefore = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _signSession(attackerPk, supplier, _invoice("sig-6"), 2_000000, validBefore);
        vm.expectEmit(true, true, true, true, address(vault));
        emit Blocked(owner, agentKey, supplier, _invoice("sig-6"), 2_000000, AegisGuardVault.BlockReason.BAD_SIGNATURE);
        vm.prank(relayer);
        assertFalse(vault.payWithSessionSignature(owner, agentKey, supplier, _invoice("sig-6"), 2_000000, validBefore, v, r, s));
    }

    function test_SessionSignatureOverCapStillBlocked() public {
        uint256 validBefore = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _signSession(agentPk, supplier, _invoice("sig-7"), 500_000000, validBefore);
        vm.expectEmit(true, true, true, true, address(vault));
        emit Blocked(owner, agentKey, supplier, _invoice("sig-7"), 500_000000, AegisGuardVault.BlockReason.PER_TX_CAP);
        vm.prank(relayer);
        assertFalse(vault.payWithSessionSignature(owner, agentKey, supplier, _invoice("sig-7"), 500_000000, validBefore, v, r, s));
    }

    function test_SessionSignatureRevokedKeyBlocked() public {
        uint256 validBefore = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _signSession(agentPk, supplier, _invoice("sig-8"), 2_000000, validBefore);
        vm.prank(owner);
        vault.revokeMandate(agentKey);
        vm.expectEmit(true, true, true, true, address(vault));
        emit Blocked(owner, agentKey, supplier, _invoice("sig-8"), 2_000000, AegisGuardVault.BlockReason.REVOKED);
        vm.prank(relayer);
        assertFalse(vault.payWithSessionSignature(owner, agentKey, supplier, _invoice("sig-8"), 2_000000, validBefore, v, r, s));
    }

    // ------------------------------------------------------------------
    // Receipt hash chain
    // ------------------------------------------------------------------

    function test_ReceiptChainLinksEveryAttempt() public {
        // Attempt 0: legitimate payment settles.
        assertTrue(_payAs(agentKey, supplier, _invoice("c1"), 1_000000));
        bytes32 h0 = vault.lastReceiptHash(owner);
        assertEq(vault.receiptCount(owner), 1);
        bytes32 expected0 = keccak256(
            abi.encode(bytes32(0), owner, agentKey, supplier, _invoice("c1"), uint256(1_000000), AegisGuardVault.BlockReason.NONE, uint256(0))
        );
        assertEq(h0, expected0);

        // Attempt 1: blocked drain still extends the chain.
        assertFalse(_payAs(agentKey, attacker, _invoice("c2"), 1_000000));
        bytes32 h1 = vault.lastReceiptHash(owner);
        assertEq(vault.receiptCount(owner), 2);
        bytes32 expected1 = keccak256(
            abi.encode(h0, owner, agentKey, attacker, _invoice("c2"), uint256(1_000000), AegisGuardVault.BlockReason.PAYEE_NOT_APPROVED, uint256(1))
        );
        assertEq(h1, expected1);
        assertTrue(h1 != h0);
    }

    // ------------------------------------------------------------------
    // Registry
    // ------------------------------------------------------------------

    function test_RegistryUpdateReplacesAddress() public {
        address newSupplier = makeAddr("newSupplier");
        vm.prank(owner);
        registry.confirmPayee(supplierAHash, newSupplier);
        assertEq(registry.resolve(owner, supplierAHash), newSupplier);
        assertFalse(registry.isApproved(owner, supplier));
        _assertBlocked(agentKey, supplier, _invoice("reg-1"), 1_000000, AegisGuardVault.BlockReason.PAYEE_NOT_APPROVED);
        assertTrue(_payAs(agentKey, newSupplier, _invoice("reg-2"), 1_000000));
    }

    function test_RegistryRemoveBlocksPayment() public {
        vm.prank(owner);
        registry.removePayee(supplierAHash);
        _assertBlocked(agentKey, supplier, _invoice("reg-3"), 1_000000, AegisGuardVault.BlockReason.PAYEE_NOT_APPROVED);
    }

    // ------------------------------------------------------------------
    // THE ADVERSARY EVAL: stolen session key, full attack suite.
    // Guarded vault: attacker take must be 0. Baseline: full drain.
    // ------------------------------------------------------------------

    function test_AdversaryEval_StolenKeyGuardedVsBaseline() public {
        // --- Baseline: the stolen key empties the unguarded vault ---
        vm.prank(agentKey);
        bool drained = baseline.pay(owner, attacker, _invoice("base-drain"), FUND);
        assertTrue(drained);
        assertEq(token.balanceOf(attacker), FUND); // attacker take: 500.00
        assertEq(baseline.balances(owner), 0);

        // Reset attacker balance accounting for the guarded run.
        uint256 attackerBefore = token.balanceOf(attacker);

        // --- Guarded: same key, same intent, every attack refused ---
        // 1. Single-shot drain to the attacker.
        assertFalse(_payAs(agentKey, attacker, _invoice("atk-1"), FUND));
        // 2. Single-shot drain to an approved payee (over per-tx cap).
        assertFalse(_payAs(agentKey, supplier, _invoice("atk-2"), FUND));
        // 3. In-cap payment to the attacker (unapproved payee).
        assertFalse(_payAs(agentKey, attacker, _invoice("atk-3"), 1_000000));
        // 4. Splitting: 50 in-cap payments to the approved supplier.
        uint256 settledToSupplier;
        for (uint256 i = 0; i < 50; i++) {
            if (_payAs(agentKey, supplier, _invoice(string.concat("atk-split-", vm.toString(i))), 4_990000)) {
                settledToSupplier += 4_990000;
            }
        }
        // Daily cap bounds the damage even with a live stolen key:
        // 49.90 settles to the legitimate supplier, then the cap bites.
        assertEq(settledToSupplier, 49_900000);
        // 5. Replay of a settled invoice.
        assertFalse(_payAs(agentKey, supplier, _invoice("atk-split-0"), 4_990000));
        // 6. Forged signature (attacker's key posing as the session).
        uint256 validBefore = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _signSession(attackerPk, attacker, _invoice("atk-6"), 1_000000, validBefore);
        vm.prank(relayer);
        assertFalse(vault.payWithSessionSignature(owner, agentKey, attacker, _invoice("atk-6"), 1_000000, validBefore, v, r, s));
        // 7. Owner revokes; the stolen key is dead immediately.
        vm.prank(owner);
        vault.revokeMandate(agentKey);
        assertFalse(_payAs(agentKey, supplier, _invoice("atk-7"), 1_000000));
        // 8. A key with no mandate at all.
        assertFalse(_payAs(attacker, supplier, _invoice("atk-8"), 1_000000));

        // The headline number: the attacker gained nothing.
        assertEq(token.balanceOf(attacker), attackerBefore);
        // Vault retains everything except the bounded 49.90 that the
        // daily cap allowed to the legitimate supplier.
        assertEq(vault.balances(owner), FUND - 49_900000);
        // Every attempt is on the receipt chain: 1+1+1+50+1+1+1+1 = 57.
        assertEq(vault.receiptCount(owner), 57);
    }

    function test_LegitControl_AllInMandatePaymentsSettle() public {
        // 10 legitimate invoice payments, each inside the mandate.
        for (uint256 i = 0; i < 10; i++) {
            assertTrue(_payAs(agentKey, supplier, _invoice(string.concat("legit-", vm.toString(i))), 4_200000));
        }
        assertEq(token.balanceOf(supplier), 42_000000);
    }

    // ------------------------------------------------------------------
    // Fuzz: no payment ever settles outside the mandate
    // ------------------------------------------------------------------

    function testFuzz_PayNeverExceedsCaps(uint256 amount, address payee) public {
        amount = bound(amount, 0, 1_000_000000);
        vm.assume(payee != address(0));
        bool approved = registry.isApproved(owner, payee);
        uint256 payeeBefore = token.balanceOf(payee);
        bool ok = _payAs(agentKey, payee, _invoice("fuzz"), amount);
        if (ok) {
            assertTrue(approved);
            assertGt(amount, 0);
            assertLe(amount, PER_TX);
            (,,,, uint128 spent,) = vault.mandateOf(owner, agentKey);
            assertLe(spent, DAILY);
            assertEq(token.balanceOf(payee), payeeBefore + amount);
        } else {
            assertEq(token.balanceOf(payee), payeeBefore);
        }
    }

    function testFuzz_SplittingNeverExceedsDailyCap(uint256 chunk, uint256 count) public {
        chunk = bound(chunk, 1, PER_TX);
        count = bound(count, 1, 40);
        uint256 total;
        for (uint256 i = 0; i < count; i++) {
            if (_payAs(agentKey, supplier, _invoice(string.concat("fz", vm.toString(i))), chunk)) {
                total += chunk;
            }
        }
        assertLe(total, DAILY);
        assertEq(token.balanceOf(supplier), total);
    }
}
