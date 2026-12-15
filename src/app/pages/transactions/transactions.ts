import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { StateService } from '../../core/state.service';
import { formatMoney } from '../../core/currency.util';
import { AccountType, CURRENCIES, TRANSACTION_TYPE_LABELS, Transaction, TransactionType } from '../../core/models';
import { formatAmountNumber, formatDateBadge, formatTimeBadge, monthKeyOf } from '../../core/format.util';
import { evaluateAmount, isAmountExpression } from '../../core/math-expr.util';
import { IconComponent } from '../../shared/icon';
import { ModalComponent } from '../../shared/modal';
import { ColorSelectComponent } from '../../shared/color-select';
import { MultiSelectComponent, MultiSelectOption } from '../../shared/multi-select';

interface TxForm {
  date: string;
  time: string;
  autoCaptureTime: boolean;
  amount: string;
  type: TransactionType;
  accountType: AccountType;
  accountId: string;
  categoryId: string;
  notes: string;
}

function blankForm(): TxForm {
  return {
    date: new Date().toISOString().slice(0, 10),
    time: '',
    autoCaptureTime: true,
    amount: '',
    type: 'expense',
    accountType: 'bank',
    accountId: '',
    categoryId: '',
    notes: '',
  };
}

/** One editable row in the Batch grid - the same fields `TxForm` carries
 * minus `time`/`autoCaptureTime` (a bulk-entry grid is for rapidly getting
 * many rows in, where the exact time of day rarely matters - every row
 * saves with no time, same as leaving auto-capture off and Time blank on
 * the single Add form). Every field is a plain string (matching how HTML
 * form controls hand values back), parsed/validated only at save time. */
interface BatchRow {
  date: string;
  type: TransactionType;
  accountType: AccountType;
  accountId: string;
  categoryId: string;
  amount: string;
  notes: string;
}

function blankBatchRow(): BatchRow {
  return { date: '', type: 'expense', accountType: 'bank', accountId: '', categoryId: '', amount: '', notes: '' };
}

/** How many blank rows the Batch grid opens with - enough to look like a
 * small spreadsheet ready to fill in, without being an intimidating wall
 * of empty rows. "+ Add Row" covers anyone who needs more. */
const BATCH_INITIAL_ROWS = 8;

/** Column order the grid presents fields in, left to right - also the
 * order a multi-cell Excel/Sheets paste is fanned out across when it
 * starts partway through a row (e.g. pasting from the Type column still
 * lands Account Type/Account/Category/Amount/Notes in the right places). */
const BATCH_FIELDS: (keyof BatchRow)[] = [
  'date',
  'type',
  'accountType',
  'accountId',
  'categoryId',
  'amount',
  'notes',
];

/** A row that's simply never been touched yet - both Date and Amount are
 * still blank. Used to skip trailing empty rows silently instead of
 * flagging every one of them as an error just for existing. Type/Account
 * Type default away from "" (so their <select>s always show something),
 * so they're deliberately not part of this check. */
function isBlankBatchRow(row: BatchRow): boolean {
  return row.date.trim() === '' && row.amount.trim() === '';
}

interface BatchRowResult {
  row: BatchRow;
  blank: boolean;
  error?: string;
  payload?: Omit<Transaction, 'id'>;
}

/** Minimum horizontal drag (px) before a touch gesture counts as a swipe. */
const SWIPE_THRESHOLD = 45;

/** Current local time as 'HH:mm', matching the `time` field's display format. */
function currentTimeString(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const TYPE_LABELS = TRANSACTION_TYPE_LABELS;

/** One distinct accent color per transaction type - reusing the app's
 * existing design tokens rather than inventing new ones - so the five
 * options in the Type picker are told apart at a glance instead of all
 * looking the same until read. Income/expense keep the green/red
 * convention used everywhere else in the app (positive/negative amounts);
 * Commitment gets its own violet token (still an outflow, but tracked
 * separately from day-to-day Expense - see `TransactionType`); the two
 * "Others" variants get their own accent/warning hues rather than reusing
 * green/red, since collapsing them onto the same colors as Income/Expense
 * would defeat the point of telling all five apart. */
const TYPE_COLORS: Record<TransactionType, string> = {
  income: 'var(--success)',
  expense: 'var(--danger)',
  commitment: 'var(--commitment)',
  'others-in': 'var(--accent)',
  'others-out': 'var(--warning)',
};

const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  bank: 'Bank',
  wallet: 'Wallet',
  card: 'Card',
  cash: 'Cash',
  others: 'Others',
};

const TYPE_LABELS_REVERSE = new Map(
  Object.entries(TYPE_LABELS).map(([k, v]) => [v.toLowerCase(), k as TransactionType]),
);
const ACCOUNT_TYPE_LABELS_REVERSE = new Map(
  Object.entries(ACCOUNT_TYPE_LABELS).map(([k, v]) => [v.toLowerCase(), k as AccountType]),
);

const CSV_HEADER = ['Date', 'Time', 'Type', 'Account Type', 'Account', 'Category', 'Amount', 'Notes'];

/** Wraps a CSV field in quotes (doubling internal quotes) only when it needs it. */
function csvField(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/** Minimal RFC4180-ish CSV parser: handles quoted fields, embedded commas/
 * newlines inside quotes, and doubled-quote escaping. Good enough for a
 * file this app itself exported (or a spreadsheet export of it). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      // handled on the following \n
    } else if (ch === '\n') {
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ''));
}

interface ImportPreview {
  toImport: Omit<Transaction, 'id'>[];
  errors: string[];
  totalRows: number;
}

/** Filter value standing for "transactions with no category". */
export const UNCATEGORIZED_FILTER = '__uncategorized__';

/** The account-filter id a transaction matches: `'<type>:<id>'` for a
 * bank/wallet/card, or just `'cash'`/`'others'` (those have no id). */
export function accountFilterKey(t: Pick<Transaction, 'accountType' | 'accountId'>): string {
  return t.accountType === 'cash' || t.accountType === 'others' ? t.accountType : `${t.accountType}:${t.accountId}`;
}

@Component({
  selector: 'app-transactions',
  standalone: true,
  imports: [FormsModule, IconComponent, ModalComponent, ColorSelectComponent, MultiSelectComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './transactions.html',
  styleUrl: './transactions.scss',
})
export class TransactionsPage {
  /** Multi-select filters - each is a list of ticked values, and an empty
   * list means "All" (no filtering on that field). A transaction must match
   * one of the ticked values in *every* non-empty filter (OR within a
   * filter, AND across filters). */
  /** `'bank:<id>'` / `'wallet:<id>'` / `'card:<id>'` / `'cash'` / `'others'` values. */
  readonly filterAccount = signal<string[]>([]);
  readonly filterType = signal<TransactionType[]>([]);
  /** categoryIds, plus `UNCATEGORIZED_FILTER` for transactions with no category. */
  readonly filterCategory = signal<string[]>([]);
  readonly searchQuery = signal('');
  /** 'all' shows every month; otherwise a 'YYYY-MM' key. Starts on the
   * current month so the list opens on something relevant rather than
   * a full, unfiltered history. */
  readonly selectedMonth = signal<string>(monthKeyOf());
  readonly showModal = signal(false);
  readonly editingId = signal<string | null>(null);
  readonly form = signal<TxForm>(blankForm());

  readonly showImportModal = signal(false);
  readonly importPreview = signal<ImportPreview | null>(null);

  readonly showBatchModal = signal(false);
  readonly batchRows = signal<BatchRow[]>([]);
  readonly accountTypeLabels = ACCOUNT_TYPE_LABELS;
  readonly batchFields = BATCH_FIELDS;

  readonly typeLabels = TYPE_LABELS;
  readonly typeOptions: TransactionType[] = ['income', 'expense', 'commitment', 'others-in', 'others-out'];

  private touchStartX = 0;
  private touchStartY = 0;

  constructor(readonly state: StateService) {}

  /** Categories offered for the form's current type. */
  readonly categoriesForType = computed(() => {
    const type = this.form().type;
    return (this.state.state()?.categories ?? []).filter((c) => c.type === type);
  });

  readonly accountOptions = computed(() => this.accountOptionsForType(this.form().accountType));

  /** Same lookup as `accountOptions`, but for an arbitrary `accountType`
   * rather than always the single Add form's own - the Batch grid needs
   * one independent lookup per row, since each row picks its own account
   * type. */
  accountOptionsForType(accountType: AccountType): { id: string; name: string; color?: string }[] {
    const s = this.state.state();
    if (!s) return [];
    switch (accountType) {
      case 'bank':
        return s.banks;
      case 'wallet':
        return s.wallets;
      case 'card':
        return s.cards;
      default:
        return [];
    }
  }

  /** Same lookup as `categoriesForType`, but for an arbitrary `type`
   * rather than always the single Add form's own - one per Batch row. */
  categoriesForRowType(type: TransactionType): { id: string; name: string; color: string }[] {
    return (this.state.state()?.categories ?? []).filter((c) => c.type === type);
  }

  /** Categories for the filter dropdown, grouped by type for an <optgroup> layout. */
  readonly categoryFilterGroups = computed(() => {
    const cats = this.state.state()?.categories ?? [];
    return this.typeOptions.map((type) => ({
      type,
      label: TYPE_LABELS[type],
      categories: cats.filter((c) => c.type === type),
    }));
  });

  /** Type filter options, each with its type color. */
  readonly typeFilterOptions: MultiSelectOption[] = this.typeOptions.map((t) => ({
    id: t,
    name: TYPE_LABELS[t],
    color: TYPE_COLORS[t],
  }));

  /** Category filter options - "Uncategorized" first, then every category
   * under its type's heading (same grouping as `categoryFilterGroups`). */
  readonly categoryFilterOptions = computed<MultiSelectOption[]>(() => [
    { id: UNCATEGORIZED_FILTER, name: 'Uncategorized' },
    ...this.categoryFilterGroups().flatMap((g) =>
      g.categories.map((c) => ({ id: c.id, name: c.name, color: c.color, group: g.label })),
    ),
  ]);

  readonly transactions = computed(() => {
    const s = this.state.state();
    if (!s) return [];
    const accounts = new Set(this.filterAccount());
    const month = this.selectedMonth();
    const types = new Set<string>(this.filterType());
    const categories = new Set(this.filterCategory());
    const query = this.searchQuery().trim().toLowerCase();

    let list = [...s.transactions];
    if (accounts.size > 0) {
      list = list.filter((t) => accounts.has(accountFilterKey(t)));
    }
    if (month !== 'all') {
      list = list.filter((t) => t.date.slice(0, 7) === month);
    }
    if (types.size > 0) {
      list = list.filter((t) => types.has(t.type));
    }
    if (categories.size > 0) {
      list = list.filter((t) => categories.has(t.categoryId || UNCATEGORIZED_FILTER));
    }
    if (query) {
      list = list.filter((t) => (t.notes ?? '').toLowerCase().includes(query));
    }
    return list.sort((a, b) => (b.date + (b.time ?? '')).localeCompare(a.date + (a.time ?? '')));
  });

  /** Summary stats for whatever is currently visible in `transactions()`,
   * so the numbers at the top always match the list below them. Commitment
   * spending is broken out from Expense (see `TransactionType`) but still
   * reduces Net Balance the same way - it's still money that's gone. */
  readonly monthlyStats = computed(() => {
    let income = 0;
    let expense = 0;
    let commitment = 0;
    for (const t of this.transactions()) {
      if (t.type === 'income') income += t.amount;
      else if (t.type === 'expense') expense += t.amount;
      else if (t.type === 'commitment') commitment += t.amount;
    }
    return { income, expense, commitment, net: income - expense - commitment };
  });

  readonly statsPeriodLabel = computed(() => (this.selectedMonth() === 'all' ? 'All-Time' : 'Monthly'));

  /** "Net Balance" stat value - sign-then-symbol-then-magnitude, so a
   * negative net renders "-{{symbol}}500.00" rather than
   * "{{symbol}}-500.00" (the minus sign `formatAmountNumber` itself
   * produces sandwiched after the symbol instead of before it - the same
   * defect class `formatMoney` was fixed for). */
  readonly netStatLabel = computed(() => {
    const net = this.monthlyStats().net;
    const sign = net < 0 ? '-' : '';
    return `${sign}${this.currencySymbol()}${formatAmountNumber(Math.abs(net))}`;
  });

  readonly currencySymbol = computed(() => {
    const currency = this.state.state()?.settings.currency;
    return CURRENCIES.find((c) => c.value === currency)?.symbol ?? '';
  });

  /** Account filter options, grouped Banks / E-Wallets / Cards / Other.
   * Ids match `accountFilterKey`. */
  readonly filterOptions = computed<MultiSelectOption[]>(() => {
    const s = this.state.state();
    if (!s) return [];
    return [
      ...s.banks.map((b) => ({ id: `bank:${b.id}`, name: b.name, color: b.color, group: 'Banks' })),
      ...s.wallets.map((w) => ({ id: `wallet:${w.id}`, name: w.name, color: w.color, group: 'Wallets' })),
      ...s.cards.map((c) => ({ id: `card:${c.id}`, name: c.name, color: c.color, group: 'Cards' })),
      { id: 'cash', name: 'Cash', group: 'Other' },
      { id: 'others', name: 'Others', group: 'Other' },
    ];
  });

  money(amount: number): string {
    return formatMoney(amount, this.state.state()!.settings.currency);
  }

  /** Number part only (e.g. "1,234.50"), for the split-currency-symbol amount styling. */
  numberPart(amount: number): string {
    return formatAmountNumber(amount);
  }

  categoryName(id?: string): string {
    if (!id) return 'Uncategorized';
    return this.state.state()?.categories.find((c) => c.id === id)?.name ?? 'Uncategorized';
  }

  categoryColor(id?: string): string {
    return this.state.state()?.categories.find((c) => c.id === id)?.color ?? '#94A3B8';
  }

  typeColor(type: TransactionType): string {
    return TYPE_COLORS[type];
  }

  accountLabel(t: Transaction): string {
    const s = this.state.state();
    if (!s) return '';
    if (t.accountType === 'cash') return 'Cash';
    if (t.accountType === 'others') return 'Others';
    const list = t.accountType === 'bank' ? s.banks : t.accountType === 'wallet' ? s.wallets : s.cards;
    return list.find((a) => a.id === t.accountId)?.name ?? '—';
  }

  /** The specific bank/wallet/card's own color (set in Accounts), so the
   * account name next to a transaction gets a dot just like the category
   * name does - Cash/Others fall back to a neutral gray since they have no
   * color of their own in the data model. */
  accountColor(t: Transaction): string {
    const s = this.state.state();
    if (!s) return '#94A3B8';
    if (t.accountType === 'cash' || t.accountType === 'others') return '#94A3B8';
    const list = t.accountType === 'bank' ? s.banks : t.accountType === 'wallet' ? s.wallets : s.cards;
    return list.find((a) => a.id === t.accountId)?.color ?? '#94A3B8';
  }

  /** Human label for the month nav bar, e.g. "September 2026" or "All Transactions". */
  monthLabel(): string {
    const m = this.selectedMonth();
    if (m === 'all') return 'All Transactions';
    const [y, mo] = m.split('-').map(Number);
    return new Date(y, mo - 1, 1).toLocaleDateString(undefined, {
      month: 'long',
      year: 'numeric',
    });
  }

  /** Short day/month for the stacked date badge, e.g. { day: '13', month: 'JUL' }. */
  dateBadge(dateStr: string): { day: string; month: string } {
    return formatDateBadge(dateStr);
  }

  /** '13:05' -> '1:05 PM', matching the pill time badge in the design. */
  timeBadge(time?: string): string | null {
    return formatTimeBadge(time);
  }

  shiftMonth(delta: number): void {
    const m = this.selectedMonth();
    const base = m === 'all' ? new Date() : (() => {
      const [y, mo] = m.split('-').map(Number);
      return new Date(y, mo - 1, 1);
    })();
    base.setMonth(base.getMonth() + delta);
    this.selectedMonth.set(monthKeyOf(base));
  }

  toggleAllMonths(): void {
    this.selectedMonth.set(this.selectedMonth() === 'all' ? monthKeyOf() : 'all');
  }

  onTouchStart(event: TouchEvent): void {
    const t = event.touches[0];
    this.touchStartX = t.clientX;
    this.touchStartY = t.clientY;
  }

  onTouchEnd(event: TouchEvent): void {
    const t = event.changedTouches[0];
    const dx = t.clientX - this.touchStartX;
    const dy = t.clientY - this.touchStartY;
    // Ignore mostly-vertical drags so normal list scrolling isn't
    // mistaken for a month swipe.
    if (Math.abs(dx) < SWIPE_THRESHOLD || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    // Swipe left (finger moving left, dx < 0) advances to the next
    // month, like turning a page forward; swipe right goes back.
    this.shiftMonth(dx < 0 ? 1 : -1);
  }

  openAdd(): void {
    this.editingId.set(null);
    this.form.set(blankForm());
    this.showModal.set(true);
  }

  openEdit(t: Transaction): void {
    this.editingId.set(t.id);
    this.form.set({
      date: t.date,
      time: t.time ?? '',
      // Editing shows the time that was actually recorded rather than
      // silently overwriting it with "now" on save; the user can flip
      // auto-capture back on if they do want to re-stamp it.
      autoCaptureTime: false,
      amount: String(t.amount),
      type: t.type,
      accountType: t.accountType,
      accountId: t.accountId ?? '',
      categoryId: t.categoryId ?? '',
      notes: t.notes ?? '',
    });
    this.showModal.set(true);
  }

  onTypeChange(type: TransactionType): void {
    this.form.update((f) => ({ ...f, type, categoryId: '' }));
  }

  onAccountTypeChange(accountType: AccountType): void {
    this.form.update((f) => ({ ...f, accountType, accountId: '' }));
  }

  /** Amount fields accept formulas like "5.4+6.3"; on blur, replace the formula with its result. */
  resolveFormAmount(): void {
    const value = evaluateAmount(this.form().amount);
    if (!isNaN(value)) this.form.update((f) => ({ ...f, amount: String(value) }));
  }

  resolveBatchAmount(index: number): void {
    const value = evaluateAmount(this.batchRows()[index]?.amount);
    if (!isNaN(value)) this.updateBatchCell(index, 'amount', String(value));
  }

  /** Live preview of a formula's result, shown under the amount field. */
  amountPreview(raw: string): string | null {
    if (!isAmountExpression(raw)) return null;
    const value = evaluateAmount(raw);
    return isNaN(value) ? 'Invalid formula' : '= ' + this.money(value);
  }

  save(): void {
    const f = this.form();
    const amount = evaluateAmount(f.amount);
    if (!f.date || isNaN(amount) || amount <= 0) return;
    const time = f.autoCaptureTime ? currentTimeString() : f.time || undefined;
    const payload: Omit<Transaction, 'id'> = {
      date: f.date,
      time,
      amount,
      type: f.type,
      accountType: f.accountType,
      accountId:
        f.accountType === 'cash' || f.accountType === 'others' ? undefined : f.accountId || undefined,
      categoryId: f.categoryId || undefined,
      notes: f.notes || undefined,
    };
    const id = this.editingId();
    if (id) {
      this.state.updateTransaction(id, payload);
    } else {
      this.state.addTransaction(payload);
    }
    this.showModal.set(false);
  }

  remove(id: string): void {
    if (confirm('Delete this transaction?')) {
      this.state.removeTransaction(id);
    }
  }

  // ----- Batch entry ------------------------------------------------------
  // An Excel-style grid for keying in many transactions in one sitting,
  // rather than opening the single Add form over and over. Every row is
  // validated the same way `save()` validates the single form (a date and
  // a positive amount are the only hard requirements), and pasting a
  // multi-cell range copied from an actual spreadsheet fans it out across
  // rows/columns starting at whichever cell it lands on.

  openBatch(): void {
    this.batchRows.set(Array.from({ length: BATCH_INITIAL_ROWS }, blankBatchRow));
    this.showBatchModal.set(true);
  }

  cancelBatch(): void {
    this.showBatchModal.set(false);
    this.batchRows.set([]);
  }

  addBatchRow(): void {
    this.batchRows.update((rows) => [...rows, blankBatchRow()]);
  }

  removeBatchRow(index: number): void {
    this.batchRows.update((rows) => rows.filter((_, i) => i !== index));
  }

  /** Generic single-cell edit, for every field except Type/Account Type
   * (which also need to reset a dependent field - see
   * `onBatchTypeChange`/`onBatchAccountTypeChange` below). */
  updateBatchCell(index: number, field: keyof BatchRow, value: string): void {
    this.batchRows.update((rows) =>
      rows.map((r, i) => (i === index ? { ...r, [field]: value } : r)),
    );
  }

  /** Changing a row's Type also clears its Category, same as the single
   * Add form's `onTypeChange` - the previous selection belonged to the old
   * type's category list and would otherwise silently point at the wrong
   * kind of category. */
  onBatchTypeChange(index: number, type: TransactionType): void {
    this.batchRows.update((rows) =>
      rows.map((r, i) => (i === index ? { ...r, type, categoryId: '' } : r)),
    );
  }

  /** Same idea as `onBatchTypeChange`, for Account Type -> Account. */
  onBatchAccountTypeChange(index: number, accountType: AccountType): void {
    this.batchRows.update((rows) =>
      rows.map((r, i) => (i === index ? { ...r, accountType, accountId: '' } : r)),
    );
  }

  /** Every row's validation result, in grid order - `blank` rows (never
   * touched) are silently skippable, a row with content but a problem
   * carries an `error`, and everything else carries the `payload` ready to
   * hand to `state.addTransactions`. Mirrors the single Add form's own
   * `save()` validation (a date and a positive amount are the only hard
   * requirements) rather than inventing stricter rules just because this
   * is a grid. */
  readonly batchResults = computed<BatchRowResult[]>(() =>
    this.batchRows().map((row) => {
      if (isBlankBatchRow(row)) return { row, blank: true };
      if (!row.date.trim()) return { row, blank: false, error: 'Date is required.' };
      const amount = evaluateAmount(row.amount);
      if (isNaN(amount) || amount <= 0) return { row, blank: false, error: 'Amount must be a positive number.' };
      const payload: Omit<Transaction, 'id'> = {
        date: row.date,
        amount,
        type: row.type,
        accountType: row.accountType,
        accountId:
          row.accountType === 'cash' || row.accountType === 'others' ? undefined : row.accountId || undefined,
        categoryId: row.categoryId || undefined,
        notes: row.notes.trim() || undefined,
      };
      return { row, blank: false, payload };
    }),
  );

  readonly batchValidCount = computed(
    () => this.batchResults().filter((r) => !r.blank && !r.error).length,
  );
  readonly batchErrorCount = computed(() => this.batchResults().filter((r) => r.error).length);
  readonly batchCanSave = computed(() => this.batchValidCount() > 0 && this.batchErrorCount() === 0);

  saveBatch(): void {
    if (!this.batchCanSave()) return;
    const payloads = this.batchResults()
      .map((r) => r.payload)
      .filter((p): p is Omit<Transaction, 'id'> => !!p);
    this.state.addTransactions(payloads);
    this.cancelBatch();
  }

  /** Detects a genuine multi-cell paste (more than one row, or more than
   * one tab-separated column on a single line) - copied straight out of
   * Excel/Google Sheets, that format is tab-between-columns,
   * newline-between-rows. A single pasted value (no tabs, one line) is
   * left alone entirely so the browser's own normal single-value paste
   * still happens on that cell. */
  onBatchPaste(event: ClipboardEvent, rowIndex: number, field: keyof BatchRow): void {
    const text = event.clipboardData?.getData('text') ?? '';
    if (!text) return;
    const lines = text.replace(/\r/g, '').split('\n');
    // A trailing blank line is just the newline after the last real row of
    // a copied range, not a genuine empty row to paste.
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    const isMultiCell = lines.length > 1 || lines[0].includes('\t');
    if (!isMultiCell) return;

    event.preventDefault();
    const startCol = BATCH_FIELDS.indexOf(field);

    this.batchRows.update((rows) => {
      const next = [...rows];
      while (next.length < rowIndex + lines.length) next.push(blankBatchRow());

      lines.forEach((line, r) => {
        const cells = line.split('\t');
        let target = { ...next[rowIndex + r] };
        cells.forEach((raw, c) => {
          const col = startCol + c;
          if (col >= BATCH_FIELDS.length) return; // extra columns past Notes are ignored
          target = this.applyBatchPasteCell(target, BATCH_FIELDS[col], raw.trim());
        });
        next[rowIndex + r] = target;
      });

      return next;
    });
  }

  /** Resolves one pasted cell's raw text into a `BatchRow` field.
   * Type/Account Type match against their display labels the same way CSV
   * Import matches them (case-insensitive); Account/Category match by name
   * *within the row's own (possibly just-pasted) Type/Account Type*, since
   * a pasted row's columns are read left to right in `BATCH_FIELDS` order
   * and Type/Account Type always precede the fields that depend on them.
   * An unrecognized value is left as whatever the row already had, rather
   * than clearing it or blocking the rest of the paste - the user can
   * always fix one cell by hand afterward. */
  private applyBatchPasteCell(row: BatchRow, field: keyof BatchRow, raw: string): BatchRow {
    switch (field) {
      case 'date':
        return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? { ...row, date: raw } : row;
      case 'type': {
        const type = TYPE_LABELS_REVERSE.get(raw.toLowerCase());
        return type ? { ...row, type, categoryId: '' } : row;
      }
      case 'accountType': {
        const accountType = ACCOUNT_TYPE_LABELS_REVERSE.get(raw.toLowerCase());
        return accountType ? { ...row, accountType, accountId: '' } : row;
      }
      case 'accountId': {
        if (!raw) return row;
        const match = this.accountOptionsForType(row.accountType).find(
          (a) => a.name.toLowerCase() === raw.toLowerCase(),
        );
        return match ? { ...row, accountId: match.id } : row;
      }
      case 'categoryId': {
        if (!raw) return row;
        const match = this.categoriesForRowType(row.type).find((c) => c.name.toLowerCase() === raw.toLowerCase());
        return match ? { ...row, categoryId: match.id } : row;
      }
      case 'amount': {
        const amount = evaluateAmount(raw);
        return isNaN(amount) ? row : { ...row, amount: String(amount) };
      }
      case 'notes':
        return { ...row, notes: raw };
      default:
        return row;
    }
  }

  // ----- Export ---------------------------------------------------------

  exportCsv(): void {
    const s = this.state.state();
    if (!s) return;
    const rows = this.transactions();
    const lines = [CSV_HEADER.map(csvField).join(',')];
    for (const t of rows) {
      const accName =
        t.accountType === 'bank'
          ? s.banks.find((b) => b.id === t.accountId)?.name
          : t.accountType === 'wallet'
            ? s.wallets.find((w) => w.id === t.accountId)?.name
            : t.accountType === 'card'
              ? s.cards.find((c) => c.id === t.accountId)?.name
              : t.accountType === 'cash'
                ? 'Cash'
                : 'Others';
      const catName = t.categoryId ? (s.categories.find((c) => c.id === t.categoryId)?.name ?? '') : '';
      const cols = [
        t.date,
        t.time ?? '',
        TYPE_LABELS[t.type],
        ACCOUNT_TYPE_LABELS[t.accountType],
        accName ?? '',
        catName,
        t.amount.toFixed(2),
        t.notes ?? '',
      ];
      lines.push(cols.map(csvField).join(','));
    }
    const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const suffix = this.selectedMonth() === 'all' ? 'All' : this.selectedMonth();
    a.download = `SparrowFi-Transactions-${suffix}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // ----- Import -----------------------------------------------------------

  onImportFileSelected(event: Event): void {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => this.parseImportFile(String(reader.result ?? ''));
    reader.readAsText(file);
  }

  private parseImportFile(text: string): void {
    const s = this.state.state();
    const rows = parseCsv(text);
    if (!s || rows.length === 0) {
      this.importPreview.set({ toImport: [], errors: ['That file has no rows to import.'], totalRows: 0 });
      this.showImportModal.set(true);
      return;
    }

    const [, ...dataRows] = rows;
    const toImport: Omit<Transaction, 'id'>[] = [];
    const errors: string[] = [];

    dataRows.forEach((cols, i) => {
      const rowNum = i + 2; // +1 for header row, +1 for 1-indexing
      try {
        const [dateStr, timeStr, typeLabel, accTypeLabel, accName, catName, amountStr, notes] = cols;

        const type = TYPE_LABELS_REVERSE.get((typeLabel ?? '').trim().toLowerCase());
        if (!type) throw new Error(`unrecognized Type "${typeLabel ?? ''}"`);

        if (!/^\d{4}-\d{2}-\d{2}$/.test((dateStr ?? '').trim())) {
          throw new Error(`invalid Date "${dateStr ?? ''}" (expected YYYY-MM-DD)`);
        }

        const amount = parseFloat(amountStr);
        if (isNaN(amount) || amount <= 0) throw new Error(`invalid Amount "${amountStr ?? ''}"`);

        const accountType =
          ACCOUNT_TYPE_LABELS_REVERSE.get((accTypeLabel ?? '').trim().toLowerCase()) ?? 'others';

        let accountId: string | undefined;
        if (accountType === 'bank' || accountType === 'wallet' || accountType === 'card') {
          const list = accountType === 'bank' ? s.banks : accountType === 'wallet' ? s.wallets : s.cards;
          accountId = list.find((a) => a.name.toLowerCase() === (accName ?? '').trim().toLowerCase())?.id;
        }

        let categoryId: string | undefined;
        const trimmedCat = (catName ?? '').trim();
        if (trimmedCat) {
          categoryId = s.categories.find(
            (c) => c.type === type && c.name.toLowerCase() === trimmedCat.toLowerCase(),
          )?.id;
        }

        toImport.push({
          date: dateStr.trim(),
          time: (timeStr ?? '').trim() || undefined,
          amount,
          type,
          accountType,
          accountId,
          categoryId,
          notes: (notes ?? '').trim() || undefined,
        });
      } catch (err) {
        errors.push(`Row ${rowNum}: ${err instanceof Error ? err.message : 'could not be read'}.`);
      }
    });

    this.importPreview.set({ toImport, errors, totalRows: dataRows.length });
    this.showImportModal.set(true);
  }

  confirmImport(): void {
    const preview = this.importPreview();
    if (!preview || preview.toImport.length === 0) return;
    this.state.addTransactions(preview.toImport);
    this.cancelImport();
  }

  cancelImport(): void {
    this.showImportModal.set(false);
    this.importPreview.set(null);
  }
}
