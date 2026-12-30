import { and, asc, desc, eq, gt, gte, lte } from 'drizzle-orm';
import { addDays, type IsoDate } from '../dates';
import {
	applyRules,
	suggestContraAccount,
	suggestLease,
	type SuggestionSource
} from '../domain/bank-matching';
import { paymentExpectedBy, type OpenItem } from '../domain/reminders';
import { sha256Hex } from '../encoding';
import { bankDataDates } from './bank/accounts';
import { listRules } from './bank/rules';
import { leaseHints, leasePaymentHistory } from './bank/transactions';
import type { Database } from './db';
import { bankTransactions, payments } from './db/schema';
import { listLeases, type LeaseSummary } from './leases';

// Include rent paid in the preceding month and early 30-day operating cost statement payments.
export const ADVANCE_DAYS = 31;
// Bound the candidate scan for D1 safety on accounts with large historical backlogs.
const MAX_CANDIDATES = 500;

export type PendingPayment = {
	transactionId: string;
	bookingDate: IsoDate;
	amount: number;
	source: SuggestionSource | 'amount';
};

/**
 * Positive, still unassigned bookings that match open leases by bank rule, suggestion or
 * repeated shared-payer transfer, without the loose exact-amount fallback. Used by /mietkonto
 * and arrears notices; omits IBAN, counterpart name and purpose.
 */
export async function pendingPaymentsByLease(
	db: Database,
	accountId: string,
	leasesToCheck: readonly { leaseId: string; from: IsoDate }[],
	asOf: IsoDate,
	leases?: readonly LeaseSummary[]
): Promise<Map<string, PendingPayment[]>> {
	const result = new Map<string, PendingPayment[]>();
	if (!leasesToCheck.length) return result;
	const since = new Map<string, IsoDate>();
	let earliest = asOf;
	for (const { leaseId, from } of leasesToCheck) {
		const existing = since.get(leaseId);
		if (!existing || from < existing) since.set(leaseId, from);
		if (from < earliest) earliest = from;
	}
	const rows = await db
		.select({
			id: bankTransactions.id,
			bookingDate: bankTransactions.bookingDate,
			amount: bankTransactions.amount,
			counterpartName: bankTransactions.counterpartName,
			counterpartIban: bankTransactions.counterpartIban,
			purpose: bankTransactions.purpose
		})
		.from(bankTransactions)
		.where(
			and(
				eq(bankTransactions.accountId, accountId),
				eq(bankTransactions.status, 'unmatched'),
				gt(bankTransactions.amount, 0),
				gte(bankTransactions.bookingDate, earliest),
				lte(bankTransactions.bookingDate, asOf)
			)
		)
		.orderBy(desc(bankTransactions.bookingDate), asc(bankTransactions.id))
		.limit(MAX_CANDIDATES);
	if (!rows.length) return result;

	const [rules, history, allLeases] = await Promise.all([
		listRules(db, accountId),
		leasePaymentHistory(db, accountId),
		leases ?? listLeases(db, accountId)
	]);
	const context = { rules, leaseByIban: history.leaseByIban, leases: leaseHints(allLeases) };
	const previousByPair = new Map<string, Set<string>>();
	for (const payment of history.payments) {
		if (!payment.iban || !since.has(payment.leaseId)) continue;
		const pair = `${payment.iban}:${payment.amount}`;
		const group = previousByPair.get(pair) ?? new Set<string>();
		group.add(payment.leaseId);
		previousByPair.set(pair, group);
	}
	const add = (
		leaseId: string,
		row: { id: string; bookingDate: IsoDate; amount: number },
		source: SuggestionSource
	) => {
		const from = since.get(leaseId);
		if (!from || row.bookingDate < from) return;
		const list = result.get(leaseId) ?? [];
		list.push({
			transactionId: row.id,
			bookingDate: row.bookingDate,
			amount: row.amount,
			source
		});
		result.set(leaseId, list);
	};
	for (const row of rows) {
		if (suggestContraAccount(row, rules)) continue;
		const suggestion = suggestLease(row, context);
		if (suggestion) add(suggestion.leaseId, row, suggestion.source);
		if (row.counterpartIban && !applyRules(rules, row)) {
			const repeats = previousByPair.get(`${row.counterpartIban}:${row.amount}`);
			if (repeats) {
				for (const leaseId of repeats) {
					if (leaseId !== suggestion?.leaseId) add(leaseId, row, 'iban');
				}
			}
		}
	}
	return result;
}

/** The bank page's suggestions, plus exact amounts without a better suggestion. Read all
 * incoming rows in the window, including those beyond the first page of the bank inbox. */
async function possiblePayments(
	db: Database,
	accountId: string,
	leaseId: string,
	items: readonly OpenItem[],
	from: IsoDate,
	today: IsoDate
) {
	const rows = await db
		.select({
			id: bankTransactions.id,
			bookingDate: bankTransactions.bookingDate,
			amount: bankTransactions.amount,
			counterpartName: bankTransactions.counterpartName,
			counterpartIban: bankTransactions.counterpartIban,
			purpose: bankTransactions.purpose
		})
		.from(bankTransactions)
		.where(
			and(
				eq(bankTransactions.accountId, accountId),
				eq(bankTransactions.status, 'unmatched'),
				gt(bankTransactions.amount, 0),
				gte(bankTransactions.bookingDate, from),
				lte(bankTransactions.bookingDate, today)
			)
		)
		.orderBy(desc(bankTransactions.bookingDate), asc(bankTransactions.id));
	if (!rows.length) return [];

	const [rules, history, leases] = await Promise.all([
		listRules(db, accountId),
		leasePaymentHistory(db, accountId),
		listLeases(db, accountId)
	]);
	const context = { rules, leaseByIban: history.leaseByIban, leases: leaseHints(leases) };
	// A shared payer can pay several leases, even in one transfer. The bank page
	// preselects only one, but each lease should see a repeat of the same transfer.
	const previous = new Set(
		history.payments
			.filter((p) => p.leaseId === leaseId && p.iban)
			.map((p) => `${p.iban}:${p.amount}`)
	);
	const amounts = new Set(items.map((item) => item.open));
	amounts.add(items.reduce((sum, item) => sum + item.open, 0));
	return rows.flatMap((row) => {
		// A Gegenkonto rule takes precedence over a name in the text or a familiar amount.
		if (suggestContraAccount(row, rules)) return [];
		const suggestion = suggestLease(row, context);
		let source: SuggestionSource | 'amount';
		if (suggestion?.leaseId === leaseId) source = suggestion.source;
		else if (previous.has(`${row.counterpartIban}:${row.amount}`) && !applyRules(rules, row))
			source = 'iban';
		else if (!suggestion && amounts.has(row.amount)) source = 'amount';
		else return [];
		// The IBAN helps with matching but does not belong in the form or in the letter.
		const { id, bookingDate, amount, counterpartName, purpose } = row;
		return [{ id, bookingDate, amount, counterpartName, purpose, source }];
	});
}

async function leaseBankAccountIds(db: Database, accountId: string, leaseId: string) {
	const rows = await db
		.selectDistinct({ id: bankTransactions.bankAccountId })
		.from(payments)
		.innerJoin(bankTransactions, eq(payments.bankTransactionId, bankTransactions.id))
		.where(and(eq(payments.accountId, accountId), eq(payments.leaseId, leaseId)));
	return new Set(rows.map((row) => row.id));
}

/** Check through today even for backdated letters. The review applies only to these open
 * items and these specific suggestions. It neither settles them nor ignores a bank transaction. */
export async function reminderBankReview(
	db: Database,
	accountId: string,
	leaseId: string,
	items: readonly OpenItem[],
	today: IsoDate
) {
	if (!items.length) return null;
	const accounts = await bankDataDates(db, accountId, today);
	if (!accounts.length) return null;
	const from = addDays(items[0].dueDate, -ADVANCE_DAYS);
	const expected = paymentExpectedBy(items[items.length - 1].dueDate);
	const checkUntil = expected < today ? expected : today;
	let staleAccounts: typeof accounts;
	if (accounts.length === 1) {
		staleAccounts = accounts.filter((account) => !account.until || account.until < checkUntil);
	} else {
		const used = await leaseBankAccountIds(db, accountId, leaseId);
		if (used.size > 0) {
			staleAccounts = accounts.filter(
				(account) => used.has(account.id) && (!account.until || account.until < checkUntil)
			);
		} else if (accounts.some((account) => account.until && account.until >= checkUntil)) {
			staleAccounts = [];
		} else {
			staleAccounts = accounts.filter((account) => !account.until || account.until < checkUntil);
		}
	}
	const matches = await possiblePayments(db, accountId, leaseId, items, from, today);
	const key = matches.length ? await sha256Hex(JSON.stringify([leaseId, items, matches])) : '';
	return { accounts, staleAccounts, from, matches, key };
}

export type ReminderBankReview = Awaited<ReturnType<typeof reminderBankReview>>;
