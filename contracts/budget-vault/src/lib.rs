//! Not used. The server no longer calls this contract, because it has known problems: a junk token
//! can freeze it, budgets can be drawn from other people's deposits, and an owner can't cancel.
//! Don't deploy it.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Env, String,
};

const INSTANCE_TTL_THRESHOLD: u32 = 518_400;
const INSTANCE_TTL_BUMP: u32 = 1_036_800;
const BPS_DENOMINATOR: i128 = 10_000;
const MAX_FEE_BPS: u32 = 500;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VaultError {
    InvalidCap = 1,
    BudgetNotFound = 2,
    BudgetInactive = 3,
    BudgetExpired = 4,
    ExceedsPerTxCap = 5,
    ExceedsTotalCap = 6,
    InvalidAmount = 7,
    InvalidTip = 8,
    FeeTooHigh = 9,
    Overflow = 10,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    Treasury,
    FeeBps,
    Budget(Address),
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BudgetPolicy {
    pub owner: Address,
    pub agent: Address,
    pub token: Address,
    pub total_cap: i128,
    pub per_tx_cap: i128,
    pub spent: i128,
    pub expires_at_ledger: u32,
    pub active: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultSpendResult {
    pub creator_amount: i128,
    pub fee_amount: i128,
    pub total_paid: i128,
    pub remaining_budget: i128,
    pub fee_bps: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BudgetCreated {
    #[topic]
    pub owner: Address,
    #[topic]
    pub agent: Address,
    pub token: Address,
    pub total_cap: i128,
    pub per_tx_cap: i128,
    pub expires_at_ledger: u32,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BudgetSpent {
    #[topic]
    pub agent: Address,
    #[topic]
    pub creator: Address,
    pub item_slug: String,
    pub amount: i128,
    pub tip: i128,
    pub creator_amount: i128,
    pub fee_amount: i128,
    pub remaining_budget: i128,
}

#[contract]
pub struct Ink402BudgetVault;

#[contractimpl]
impl Ink402BudgetVault {
    pub fn __constructor(env: Env, admin: Address, treasury: Address, fee_bps: u32) {
        if fee_bps > MAX_FEE_BPS {
            soroban_sdk::panic_with_error!(&env, VaultError::FeeTooHigh);
        }
        let storage = env.storage().instance();
        storage.set(&DataKey::Admin, &admin);
        storage.set(&DataKey::Treasury, &treasury);
        storage.set(&DataKey::FeeBps, &fee_bps);
        storage.extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_BUMP);
    }

    /// Create or fund a bounded on-chain spending budget for an AI agent session key.
    /// `funder` supplies `total_cap` tokens into the vault (either the Ledger owner directly
    /// on v6.6+ or the relayer after verifying a Nano S v5.5 clear-signed Ledger approval).
    pub fn create_budget(
        env: Env,
        funder: Address,
        owner: Address,
        agent: Address,
        token: Address,
        total_cap: i128,
        per_tx_cap: i128,
        expires_at_ledger: u32,
    ) -> Result<BudgetPolicy, VaultError> {
        funder.require_auth();

        if total_cap <= 0 || per_tx_cap <= 0 || per_tx_cap > total_cap {
            return Err(VaultError::InvalidCap);
        }

        let token_client = token::Client::new(&env, &token);
        token_client.transfer(&funder, &env.current_contract_address(), &total_cap);

        let policy = BudgetPolicy {
            owner: owner.clone(),
            agent: agent.clone(),
            token: token.clone(),
            total_cap,
            per_tx_cap,
            spent: 0,
            expires_at_ledger,
            active: true,
        };

        let key = DataKey::Budget(agent.clone());
        env.storage().persistent().set(&key, &policy);
        env.storage()
            .persistent()
            .extend_ttl(&key, INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_BUMP);
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_BUMP);

        BudgetCreated {
            owner,
            agent,
            token,
            total_cap,
            per_tx_cap,
            expires_at_ledger,
        }
        .publish(&env);

        Ok(policy)
    }

    /// Autonomous agent spend: enforces per-tx cap, total cap, and expiry on-chain,
    /// then atomically splits creator payout + treasury fee (0% fee on tips).
    pub fn spend(
        env: Env,
        agent: Address,
        creator: Address,
        amount: i128,
        tip: i128,
        item_slug: String,
    ) -> Result<VaultSpendResult, VaultError> {
        agent.require_auth();

        if amount <= 0 {
            return Err(VaultError::InvalidAmount);
        }
        if tip < 0 {
            return Err(VaultError::InvalidTip);
        }

        let key = DataKey::Budget(agent.clone());
        let mut policy: BudgetPolicy = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(VaultError::BudgetNotFound)?;

        if !policy.active {
            return Err(VaultError::BudgetInactive);
        }
        if env.ledger().sequence() > policy.expires_at_ledger {
            return Err(VaultError::BudgetExpired);
        }

        let total_paid = amount.checked_add(tip).ok_or(VaultError::Overflow)?;
        if total_paid > policy.per_tx_cap {
            return Err(VaultError::ExceedsPerTxCap);
        }

        let next_spent = policy
            .spent
            .checked_add(total_paid)
            .ok_or(VaultError::Overflow)?;
        if next_spent > policy.total_cap {
            return Err(VaultError::ExceedsTotalCap);
        }

        let storage = env.storage().instance();
        let treasury: Address = storage.get(&DataKey::Treasury).unwrap();
        let fee_bps: u32 = storage.get(&DataKey::FeeBps).unwrap();

        let fee_amount = amount
            .checked_mul(fee_bps as i128)
            .ok_or(VaultError::Overflow)?
            / BPS_DENOMINATOR;
        let creator_amount = amount
            .checked_sub(fee_amount)
            .ok_or(VaultError::Overflow)?
            .checked_add(tip)
            .ok_or(VaultError::Overflow)?;

        let vault_addr = env.current_contract_address();
        let token_client = token::Client::new(&env, &policy.token);
        if creator_amount > 0 {
            token_client.transfer(&vault_addr, &creator, &creator_amount);
        }
        if fee_amount > 0 {
            token_client.transfer(&vault_addr, &treasury, &fee_amount);
        }

        policy.spent = next_spent;
        let remaining_budget = policy.total_cap - policy.spent;
        env.storage().persistent().set(&key, &policy);
        env.storage()
            .persistent()
            .extend_ttl(&key, INSTANCE_TTL_THRESHOLD, INSTANCE_TTL_BUMP);

        BudgetSpent {
            agent,
            creator,
            item_slug,
            amount,
            tip,
            creator_amount,
            fee_amount,
            remaining_budget,
        }
        .publish(&env);

        Ok(VaultSpendResult {
            creator_amount,
            fee_amount,
            total_paid,
            remaining_budget,
            fee_bps,
        })
    }

    /// Revoke an agent's budget and refund all unspent tokens back to `owner`.
    pub fn revoke_budget(env: Env, agent: Address) -> Result<i128, VaultError> {
        let key = DataKey::Budget(agent);
        let mut policy: BudgetPolicy = env
            .storage()
            .persistent()
            .get(&key)
            .ok_or(VaultError::BudgetNotFound)?;

        policy.owner.require_auth();
        if !policy.active {
            return Err(VaultError::BudgetInactive);
        }

        let refund = policy.total_cap - policy.spent;
        policy.active = false;
        env.storage().persistent().set(&key, &policy);

        if refund > 0 {
            let token_client = token::Client::new(&env, &policy.token);
            token_client.transfer(&env.current_contract_address(), &policy.owner, &refund);
        }

        Ok(refund)
    }

    pub fn get_budget(env: Env, agent: Address) -> Option<BudgetPolicy> {
        env.storage().persistent().get(&DataKey::Budget(agent))
    }
}

#[cfg(test)]
mod test;
