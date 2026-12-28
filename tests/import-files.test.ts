// Reading a bank's or broker's file (B34): what it is written in, where its rows start, which column
// is which, and how it writes dates and numbers. Every expected value is worked out by hand from
// the text in the test.

import { csvLines, decodeText, parseCsv, parseCsvTable } from "../src/lib/util/csv";
import {
  currenciesIn,
  dateOrder,
  hasDecimalComma,
  markOf,
  parseImportDate,
  parseImportNumber,
  pick,
  onlyInMarked,
  tidyNumbers,
  usesDecimalComma,
} from "../src/features/portfolio/domain/import/common";
import { guessReading } from "../src/features/portfolio/domain/import/direction";
import { planImport, toCanonicalRows, type ColumnMap } from "../src/features/portfolio/domain/import/holdings";
import {
  areStatuses,
  guessHoldingColumns,
  guessTransactionColumns,
  isNotFinal,
  openImport,
  withHeader,
  type ImportFile,
} from "../src/features/portfolio/domain/import/layout";
import {
  NEW_ENTITY,
  planTransactionImport,
  toCanonicalTxnRows,
  type TxnColumnMap,
  type TxnImportContext,
  type TxnParseOptions,
} from "../src/features/portfolio/domain/import/transactions";
import type { Account, AccountType, Category } from "../src/features/portfolio/model/types";
import { done, eq, ok, section } from "./_harness";

const TODAY = "2026-12-23";
const T0 = "2024-01-01T00:00:00.000Z";
const file = (content: string | Uint8Array): ImportFile => {
  const f = openImport("test.csv", content);
  if (typeof f === "string") throw new Error(f);
  return f;
};
const said = (content: string | Uint8Array): string => {
  const f = openImport("test.csv", content);
  return typeof f === "string" ? f : `read: ${f.table.rows.length} rows`;
};
const bytes = (...b: number[]): Uint8Array => new Uint8Array(b);
const latin = (s: string): Uint8Array => new Uint8Array([...s].map((c) => c.charCodeAt(0)));
const utf16 = (s: string): Uint8Array => bytes(0xff, 0xfe, ...[...s].flatMap((c) => [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8]));
const show = (map: object): string =>
  Object.entries(map)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");

section("[file] what it is written in (BUG-103)");
{
  eq(decodeText(latin("Caf\u00e9,\u00a33.00")), "Café,£3.00", "one byte per letter, as older Windows programs write it");
  eq(decodeText(new TextEncoder().encode("Café,₹3")), "Café,₹3", "UTF-8 stays UTF-8");
  eq(file(utf16("Date,Amount\n14/03/2024,5\n")).table.rows[0]!["Amount"], "5", "UTF-16, as Excel's \"Unicode text\"");
  eq(file("\ufeffDate,Amount\n14/03/2024,5\n").table.headers[0], "Date", "a mark at the start isn't part of the first name");
  ok(said(bytes(0x50, 0x4b, 3, 4)).startsWith("This is an Excel file"), "an .xlsx says how to go on");
  ok(said(bytes(0xd0, 0xcf, 0x11, 0xe0)).startsWith("This is an Excel file"), "an .xls too");
  ok(said(latin("%PDF-1.7")).startsWith("This is a PDF"), "a PDF says so");
  ok(said("<html><table><tr><td>Date</td></tr></table>").startsWith("This is a web page"), "a web page named .xls or .csv says so");
  eq(said("\n\n"), "There is nothing in it.", "an empty file");
  eq(said("Date,Amount\n"), "It has one line only, so there are no rows to import.", "only column names");
  ok(said("Hello\nworld\n").startsWith("It has one column only."), "no columns");
}

section("[file] quotes (BUG-48)");
{
  const amounts = (csv: string): string => parseCsvTable(csv).rows.map((r) => `${r["Note"]}=${r["Amount"]}`).join(" | ");
  eq(amounts('Date,Note,Amount\n1,"a,b",10\n2,"say ""hi""",20\n'), 'a,b=10 | say "hi"=20', "proper quotes");
  eq(amounts('Date,Note,Amount\n1,"shop,10\n2,tea,20\n3,bus,30\n'), '"shop=10 | tea=20 | bus=30', "a quote that is never closed is a character, and no row is lost");
  eq(amounts('Date,Note,Amount\n1,"shop,10\n2,the "big" one,20\n3,bus,30\n'), '"shop=10 | the "big" one=20 | bus=30', "nor when another quote comes later");
  eq(amounts('Date,Note,Amount\n1, "two, parts",500\n'), "two, parts=500", "spaces before a quote");
  eq(amounts('Date,Note,Amount\n1,"line one\nline two",7\n'), "line one\nline two=7", "a line break inside quotes stays in its cell");
  eq(amounts('Date,Note,Amount\n1,5" pipe,9\n'), '5" pipe=9', "a quote inside a text");
  eq(JSON.stringify(parseCsv('a,"')), '[["a","\\""]]', "a lone quote at the end");
  eq(JSON.stringify(parseCsv("a,b\r\nc,d\re,f\n")), '[["a","b"],["c","d"],["e","f"]]', "all three line ends");

  const shifted = parseCsvTable("Date,Note,Amount,Balance\n1,one,10,90\n2,rent, march,7000,345\n3,two,20,70\n");
  eq([...(shifted.bad?.keys() ?? [])].join(), "2", "a comma in a text without quotes: that row has a cell too many");
  const { rows, skipped } = toCanonicalTxnRows(shifted, { date: "Date", amount: "Amount" }, opts());
  eq(rows.length, 0, "(those dates aren't dates)");
  ok(skipped.some((s) => s.row === 2 && s.reason.startsWith("It has more cells")), "and is left out with the reason, not read from the wrong cell");
  eq(parseCsvTable("Date,Amount\n1,10,\n2,20,\n3,30,\n").bad, undefined, "a comma at the end of every row is no extra cell");
  eq(parseCsvTable("Date,Amount\n1,10,x\n2,20,y\n3,30,z\n").headers.join("|"), "Date|Amount|Column 3", "the same extra cell on every row is a column without a name");
  eq(parseCsvTable("Amount,Amount\n1,2\n").headers.join("|"), "Amount|Amount (2)", "two columns with one name stay two");
}

section("[file] where the rows start, and what stands between the cells (BUG-94)");
{
  const head = (f: ImportFile): string => `${f.header}: ${f.table.headers.join("|")}, ${f.table.rows.length} rows`;
  const pre = file("Account Name :,A PERSON\nAccount Number :,00000012345\nStatement from 01/04/2024 to 30/04/2024\n\nTxn Date,Description,Debit,Credit,Balance\n1 Apr 2024,TO TRANSFER,100.00,,900.00\n");
  eq(head(pre), "3: Txn Date|Description|Debit|Credit|Balance, 1 rows", "the bank's own details stand above the names");
  eq(head(withHeader(pre, 0)), "0: Account Name :|A PERSON, 4 rows", "another line can be picked");
  eq(head(file("Datum;Text;Betrag\n14.03.2024;Miete;-1.200,00\n15.03.2024;Tee;-3,00\n")), "0: Datum|Text|Betrag, 2 rows", "semicolons, with the comma as decimal mark");
  eq(head(file("Date\tNote\tAmount\n14/03/2024\tRent, March\t1,200.00\n")), "0: Date|Note|Amount, 1 rows", "tabs, as copied from a spreadsheet");
  eq(head(file('"03/14/2024","-1200.00","*","","RENT"\n"03/15/2024","5000.00","*","","PAYROLL"\n')), "-1: Column 1|Column 2|Column 3|Column 5, 2 rows", "no names at all: the first row is a row");
  eq(file("Txn Date,Description,Ref No./Cheque No.,Debit\n14/03/2024,Shop,,5\n").header, 0, "a name with dots in it is no number");
  eq(csvLines("a;b,c\nd;e\nf;g\n")[0]!.join("|"), "a|b,c", "the one that cuts most lines alike wins");
}

section("[file] numbers (BUG-44, BUG-65)");
{
  const numbers: Array<[string, number | null]> = [
    ["1,234.56", 1234.56], ["12,34,567.89", 1234567.89], ["-1200.00", -1200], ["(500.00)", -500], ["($5.00)", -5],
    ["+150000.00", 150000], ["500-", -500], ["\u2212500", -500], ["- 500", -500], ["-$1,200.00", -1200], ["$-5", -5],
    ["Rs. 500", 500], ["Rs.1,250.50", 1250.5], ["AED 1,250.00", 1250], ["USD100", 100], ["\u00a5500", 500], ["\u20b9500", 500],
    ["500 CR", 500], ["500.00 Dr", -500], ["0.00 Dr", 0],
    ["1.250,00", null], ["3,50", null], ["0,125", null], ["-", null], ["1e3", null], ["5 credit", null], ["", null], ["100 DRS", null],
  ];
  for (const [raw, n] of numbers) eq(parseImportNumber(raw), n, `"${raw}" is ${n ?? "refused"}`);
  eq(["500 CR", "500.00 Dr", "CR 500", "500", "100 DRS"].map((x) => markOf(x) ?? "-").join(), "cr,dr,cr,-,-", "CR and DR next to an amount");

  eq(["Rs. 500", "Amount (GBP)", "$5", "500", "USD or EUR", "Doctors"].map((x) => currenciesIn(x).slice(0, 2).join("/") || "-").join(), "INR,GBP,USD/SGD,-,-,-", "the currency a cell or a name says");
  const euro = file("Date;Text;Amount\n14.03.2024;Car;12.500\n15.03.2024;Fuel;0,125\n16.03.2024;Rent;1.250,00\n").table;
  eq(hasDecimalComma(euro, ["Amount"]), true, "one 1.250,00 settles it for the file");
  eq(tidyNumbers(euro, ["Amount"], true).rows.map((r) => r["Amount"]).join(), "12500,0.125,1250.00", "so 12.500 is twelve thousand five hundred there");
  const plain = file("Date,Text,Amount\n14/03/2024,Car,12.500\n15/03/2024,Fuel,-\n").table;
  eq(hasDecimalComma(plain, ["Amount"]), null, "nothing says it here, either way");
  eq(hasDecimalComma(file("Date;Amount\n1;12.500\n2;1.250.50\n3;40.25\n").table, ["Amount"]), false, "one 40.25 says the dot is for decimals");
  const tidy = tidyNumbers(plain, ["Amount"], false).rows.map((r) => r["Amount"]).join("/");
  eq(tidy, "12.500/", "a lone dash is an empty cell");
  eq(hasDecimalComma(file("Date;Amount\n1;1,234.50\n2;3,50\n").table, ["Amount"]), false, "a file with 1,234.50 uses the dot, so 3,50 stays refused");
  eq(tidyNumbers(plain, ["Text"], false), plain, "nothing to tidy: the same table");

  const card = file("Date,Text,Amount\n14/03/2024,Shoe shop,1250.50\n15/03/2024,Payment,500.00 Cr\n").table;
  eq(tidyNumbers(card, ["Amount"], false, "Amount").rows.map((r) => r["Amount"]).join(), "-1250.50,500.00 Cr", "a card that marks only what comes in: the others are money out");
  const marks = (...cells: string[]): string => {
    const t = file(`Date,Text,Amount\n${cells.map((c, i) => `${10 + i}/03/2024,x,${c}`).join("\n")}\n`).table;
    return `${onlyInMarked(t, "Amount")}|${onlyInMarked(t, "Amount", true)}`;
  };
  eq([marks("5", "9 Cr"), marks("5", "9 Cr", "4 Dr"), marks("5", "9"), marks("5", "-9")].join(" "), "true|true false|false false|true false|false", "only money in is marked: seen here, or in the last file when this one has neither a mark nor a minus");
  eq(["1.234.567", "1.234.56", "01.03.2026", "0.123.456"].map((x) => String(usesDecimalComma(x))).join(), "true,null,null,null", "points between thousands say comma for decimals; a date doesn't");
  const mixed = file("Date;Text;Amount\n14.03.2024;a;1.250,00\n15.03.2024;b;3.50\n16.03.2024;c;Rs. 12.500\n17.03.2024;d;-7,25\n").table;
  eq(tidyNumbers(mixed, ["Amount"], true).rows.map((r) => r["Amount"]).join("|"), "1250.00|3.50| 12500|-7.25", "a cell whose point can't be for thousands stays as it is");
}

section("[file] dates (BUG-64)");
{
  const dates: Array<[string, string | null]> = [
    ["14/03/2024", "2024-03-14"], ["14.03.24", "2024-03-14"], ["2024-03-14", "2024-03-14"], ["2024/3/5", "2024-03-05"],
    ["20240314", "2024-03-14"], ["20240314;102233", "2024-03-14"], ["2024-03-05T10:22:33+05:30", "2024-03-05"], ["2024-03-05, 10:22:33", "2024-03-05"],
    ["Mar 14, 2024", "2024-03-14"], ["14-Mar-24", "2024-03-14"], ["14 March, 2024", "2024-03-14"], ["Thu, 14 Mar 2024", "2024-03-14"], ["1 Apr'24", "2024-04-01"],
    ["05/03/2024 10:22 PM", "2024-03-05"],
    ["2024-03-051", null], ["14/03/2024 junk", null], ["31/02/2024", null], ["12 constructor 2024", null], ["March 2024", null], ["240314", null],
  ];
  for (const [raw, iso] of dates) eq(parseImportDate(raw, true), iso, `"${raw}" is ${iso ?? "no date"}`);
  const orderOn = (today: string, ...d: string[]): string => {
    const o = dateOrder(d, today);
    return `${o.dayFirst ? "day" : "month"} first${o.sure ? "" : "?"}`;
  };
  const order = (...d: string[]): string => orderOn(TODAY, ...d);
  eq(order("03/04/2024", "14/04/2024"), "day first", "a 14 can't be a month");
  eq(order("03/14/2024", "03/04/2024"), "month first", "nor here");
  eq(order("03/04/2024", "05/04/2024"), "day first?", "two dates that read both ways: the person says");
  eq(order("01/02/2024", "01/03/2024", "01/04/2024", "02/01/2024"), "month first", "day first, these would jump from April back to January");
  eq(order("12/11/2025", "01/12/2025", "02/12/2025"), "day first", "month first, these would jump from December back to January");
  eq(order("02/12/2025", "01/12/2025", "12/11/2025"), "day first", "newest first too");
  eq(order("12/11/2026", "12/12/2026", "12/10/2026"), "day first?", "in no order either way");
  eq(order("01/02/2027", "02/01/2026"), "day first?", "in the future both ways");
  // BUG-126. Read on 5 December, with a payment booked for the 7th: day first, one date is still to come.
  eq(orderOn("2026-12-05", "01/12/2026", "03/12/2026", "04/12/2026", "07/12/2026"), "day first?", "a date after today doesn't say which way they read");
  eq(orderOn("2026-12-05", "01/12/2026", "13/12/2026"), "day first", "a 13 still does, also in days to come");
  // Trades by symbol, not by day: 3 Feb, 5 Jan, 6 Feb. Month first they are 2 Mar, 1 May and 2 Jun, in order and all still to come.
  eq(orderOn("2026-02-10", "03/02/2026", "05/01/2026", "06/02/2026"), "day first?", "an order that only fits in days to come isn't sure");
  eq(orderOn("2026-06-02", "03/02/2026", "05/01/2026", "06/02/2026"), "month first", "it is once the last of them is today");
  eq(orderOn("2026-02-10", "11/01/2026", "02/02/2026", "03/02/2026", "12/02/2026"), "day first?", "nor when the right way has one: 11 Jan, 2, 3 and 12 Feb");
  eq(order("2024-03-14", "5 May 2024", "05/05/2024"), "day first", "nothing to ask when every date reads one way");
}

section("[file] which column is which (BUG-68)");
{
  const txn = (headers: string, row = headers.replace(/[^,]+/g, "x")): string => show(guessTransactionColumns(file(`${headers}\n${row}\n`)));
  eq(txn("Date,Description,Amount,Account Balance", "14/03/2024,Shop,-1.00,99.00"), "date=Date, balance=Account Balance, note=Description, amount=Amount", "\"Account Balance\" is a balance, not an account");
  eq(txn("Value Date,Amount,Remarks", "14/03/2024,5,x"), "date=Value Date, note=Remarks, amount=Amount", "\"Value Date\" is a date, not an amount");
  eq(txn("Date,Debit/Credit,Amount", "14/03/2024,DR,5"), "date=Date, type=Debit/Credit, amount=Amount", "one Debit/Credit column of words is the type");
  eq(txn("Tran Date,PARTICULARS,DR,CR,BAL", "14/03/2024,Shop,5,,95"), "date=Tran Date, balance=BAL, amount=DR, credit=CR, note=PARTICULARS", "DR, CR and BAL");
  eq(txn("Txn Date,Description,Ref No./Cheque No.,Debit,Credit,Balance", "14/03/2024,Shop,,5,,95"), "date=Txn Date, balance=Balance, amount=Debit, credit=Credit, note=Description", "a bank's two columns");
  eq(
    txn("Type,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance", "CARD_PAYMENT,2024-03-14 10:22:33,2024-03-15 10:00:00,Cafe,-3.50,0.00,EUR,COMPLETED,96.50"),
    "date=Started Date, balance=Balance, status=State, type=Type, currency=Currency, note=Description, amount=Amount",
    "a status column is known by its words",
  );
  eq(txn("Date,Name,State,Amount", "14/03/2024,Shop,Texas,5"), "date=Date, amount=Amount", "a state that is a place is no status");
  eq(txn("Date,Details,Reward Header,Intl.Amount,Amount(in Rs),BillingAmountSign", "14/03/2024,Shop,x,0,450.00,CR"), "date=Date, type=BillingAmountSign, note=Details, amount=Amount(in Rs)", "a card's own amount, not the one in foreign money, and its sign column");
  eq(txn("Date,Details,Amount,Amount (INR)", "14/03/2024,Shop,0.00,450.00"), "date=Date, note=Details, amount=Amount (INR)", "a column of zeros isn't the amount");
  eq(txn("Date,Details,Expense Head,Amount", "14/03/2024,Shop,Food,5"), "date=Date, note=Details, category=Expense Head, amount=Amount", "a head is a category");
  eq(txn("Date,To Whom,Amount", "14/03/2024,Shop,5"), "date=Date, amount=Amount", "\"To Whom\" is a shop, not an owner");
  eq(show(guessTransactionColumns(file("Datum;Text;Betrag\n14.03.2024;Miete;-1.200,00\n"))), "date=Datum, amount=Betrag, note=Text", "names it doesn't know: by what is in the columns");
  eq(show(guessTransactionColumns(file('"03/14/2024","-1200.00","*","","RENT"\n"03/15/2024","5000.00","*","","PAYROLL"\n'))), "date=Column 1, amount=Column 2, note=Column 5", "no names: the same");
  // What is still to be paid isn't what a row moved (BUG-171). Beside another column the person says which one is the amount.
  const due = (headings: string): string => show(guessTransactionColumns(file(`${headings}\n13/12/2026,SHOP,500.00,700.00,DR\n14/12/2026,PAY,900.00,300.00,CR\n`)));
  for (const pair of ["Value,Amount due", "Sum,Amount outstanding", "Amount due,Amount"]) eq(due(`Date,Text,${pair},Dr/Cr`), "date=Date, type=Dr/Cr", `"${pair}": the person is asked for the amount`);
  for (const name of ["Amount payable", "Amount unpaid", "Amount owing", "Amount pending", "Amount to be paid", "Net payable"]) eq(due(`Date,Text,Value,${name},Dr/Cr`), "date=Date, type=Dr/Cr", `and so with "${name}"`);
  eq(due("Date,Text,Amount,Amount due,Dr/Cr"), "date=Date, type=Dr/Cr, amount=Amount", "an amount that stands first is taken, as before");
  eq(txn("Date,Biller,Bill No,Amount due,Balance", "14/03/2026,Water,1042,52.00,948.00"), "date=Date, balance=Balance, amount=Amount due", "in a list of bills it is the amount, beside a bill's number and a balance");
  eq(txn("Date,Details,Billing Amount,Transaction Amount (USD)", "14/03/2026,Shoes,520.00,6.50"), "date=Date, note=Details, amount=Billing Amount", "other names are read as before");
  // A date column with a name it doesn't know (BUG-158): what the other names say still counts.
  const POSTED = "11/13/2026;PAYROLL;2,500.00;Cr\n11/30/2026;BOOKS, ONLINE;40.25;Dr";
  eq(show(guessTransactionColumns(file(`Posted;Details;Amount;Dr/Cr\n${POSTED}\n`))), "date=Posted, amount=Amount, note=Details, type=Dr/Cr", "only the date has no name: it is found by its cells, and the Dr/Cr column by its name");
  eq(show(guessTransactionColumns(file(`Posted;Text;Sum;Dr/Cr\n${POSTED}\n`))), "date=Posted, amount=Sum, note=Text, type=Dr/Cr", "nor has the amount, nor the text");
  eq(
    show(guessTransactionColumns(file("Posted;Shop;Paid;Currency;Balance;Category\n14/03/2026;Bakery;5.00;EUR;95.00;Food\n15/03/2026;Cinema;7.50;EUR;87.50;Going out\n"))),
    "date=Posted, amount=Paid, note=Shop, balance=Balance, currency=Currency, category=Category",
    "the balance, the currency and the category keep their columns, and no other field gets one of them",
  );
  eq(show(guessTransactionColumns(file("Posted,Category,Paid\n14/03/2026,Groceries,5.00\n"))), "date=Posted, amount=Paid, category=Category", "a category isn't the note as well");
  eq(show(guessTransactionColumns(file("Posted,Category,Shop,Paid\n14/03/2026,Groceries,Corner shop,5.00\n"))), "date=Posted, amount=Paid, note=Shop, category=Category", "the longest text that is nothing else is");
  eq(show(guessTransactionColumns(file("Posted,Text,Credit\n14/03/2026,Wage,5.00\n"))), "date=Posted, amount=Credit, note=Text", "one column of money is the amount, whatever its name");
  eq(show(guessTransactionColumns(file("Posted,Text,Card amount\n14/03/2026,Tea,5.00\n"))), "date=Posted, amount=Card amount, note=Text", "and it isn't the account as well");
  eq(show(guessTransactionColumns(file("Posted,Text,Out,Credit\n14/03/2026,Tea,5.00,\n15/03/2026,Wage,,9.00\n"))), "date=Posted, amount=Out, note=Text", "money in without a name for money out is no pair: left for the person, as before");
  // The amount by its name first, then by its cells. 520 is money out, 3,880 what is left after it.
  eq(txn("Posted,Description,Balance,Amount,Dr/Cr", "14/03/2026,Shoes,3880.00,520.00,DR"), "date=Posted, amount=Amount, note=Description, balance=Balance, type=Dr/Cr", "a balance before the amount isn't the amount");
  eq(txn("Posted,Reference,Description,Amount,Dr/Cr", "14/03/2026,100234,Shoes,520.00,DR"), "date=Posted, amount=Amount, note=Description, type=Dr/Cr", "nor is a reference number");
  eq(txn("Posted,Text,Balance,Sum,Dr/Cr", "14/03/2026,Shoes,3880.00,520.00,DR"), "date=Posted, amount=Sum, note=Text, balance=Balance, type=Dr/Cr", "without its name it is the only column of numbers beside a balance");
  eq(txn("Posted,Account No,Text,Fee,Sum,Dr/Cr", "14/03/2026,55512345,Shoes,1.00,520.00,DR"), "date=Posted, amount=Account No, note=Text", "beside a fee it isn't certain which one is the amount: the person is asked, as before");
  eq(txn("Posted,Text,Points,Sum,Dr/Cr", "14/03/2026,Shoes,0,520.00,DR"), "date=Posted, amount=Points, note=Text", "nor beside points, though there are none: a heading alone rules no column out");
  // Two columns that it could be: only what the cells say, as in v1.2.0, so that the app asks about a row.
  eq(txn("Posted,Text,Solde,Sum,Dr/Cr", "14/03/2026,Shoes,3880.00,520.00,DR"), "date=Posted, amount=Solde, note=Text", "a balance under a name it doesn't know: the Dr/Cr column is left for the person, as before");
  eq(txn("Posted,Reference,Text,Sum,Dr/Cr", "14/03/2026,100234,Shoes,520.00,DR"), "date=Posted, amount=Reference, note=Text", "and so with a reference number and no name for the amount");
  eq(txn("Posted,Text,Balance,Dr/Cr", "14/03/2026,Shoes,3880.00,DR"), "date=Posted, amount=Balance, note=Text", "and when a balance is all there is");
  eq(txn("Posted,Text,Total points,Sum,Dr/Cr", "14/03/2026,Shoes,12,520.00,DR"), "date=Posted, amount=Total points, note=Text", "\"Total\" is no sure name for the amount: the person is asked");
  eq(txn("Posted,Text,Total,Cashback amount,Dr/Cr", "14/03/2026,Shoes,520.00,5.20,DR"), "date=Posted, amount=Total, note=Text", "nor is another amount");
  eq(txn("Posted,Text,Amount,Amount (INR),Dr/Cr", "14/03/2026,Shoes,6.50,520.00,DR"), "date=Posted, amount=Amount, note=Text", "nor a name that two columns have");
  eq(txn("Posted,Text,Cashback amount,Txn Amt.,Dr/Cr", "14/03/2026,Shoes,5.20,520.00,DR"), "date=Posted, amount=Cashback amount, note=Text", "nor beside one that is called nothing but amount: that can be the one in foreign money");
  eq(txn("Posted,Text,Card amount,Dr/Cr", "14/03/2026,Shoes,520.00,DR"), "date=Posted, amount=Card amount, note=Text, type=Dr/Cr", "a card's amount is the amount, not the account");
  // "Amount" and more words can be another figure, like what is still to pay.
  const two = (headings: string): string => show(guessTransactionColumns(file(`${headings}\n13/12/2026,SHOP,500.00,700.00,DR\n14/12/2026,PAY,900.00,300.00,CR\n`)));
  eq(two("Posted,Text,Sum,Amount outstanding,Dr/Cr"), "date=Posted, amount=Sum, note=Text", "an amount outstanding beside another column of numbers: the person is asked");
  eq(two("Posted,Text,Value,Amount due,Dr/Cr"), "date=Posted, amount=Value, note=Text", "and an amount due");
  eq(two("Posted,Text,Amount,Amount converted,Dr/Cr"), "date=Posted, amount=Amount, note=Text", "two that begin so: either can be the one in the account's money");
  for (const name of ["Amount", "Amt.", "Txn Amount", "Transaction Amount (INR)", "Amount(in Rs)", "Amount ($)", "Amount in USD", "AMOUNT US$", "Amount in Rupees", "Amount Dr/Cr"]) {
    eq(two(`Posted,Text,Ref,${name},Dr/Cr`), `date=Posted, amount=${name}, note=Text, type=Dr/Cr`, `"${name}" is nothing but the amount`);
  }
  eq(txn("Posted,Text,Balance,Amount paid,Dr/Cr", "14/03/2026,Shoes,3880.00,520.00,DR"), "date=Posted, amount=Amount paid, note=Text, balance=Balance, type=Dr/Cr", "with no other column that it could be, \"Amount paid\" is the amount");
  // A name that rules a column out, like a foreign amount or a tax, can stand in the name of the amount itself.
  const cheque = (name: string): string => show(guessTransactionColumns(file(`Posted,Text,${name},Dr/Cr,Cheque No\n13/12/2026,Rent,500.00,DR,100201\n14/12/2026,Pay,900.00,CR,100202\n`)));
  for (const name of ["Amount in local currency", "Local Currency Amount", "Amount (excl. tax)", "Amount incl. fees", "Total incl. tax", "Net after fees"]) {
    eq(cheque(name), `date=Posted, amount=${name}, note=Text`, `"${name}" beside a cheque number: the person is asked, and no cheque number is an amount`);
  }
  eq(two("Posted,Text,Amount,Total,Dr/Cr"), "date=Posted, amount=Amount, note=Text", "\"Amount\" beside a \"Total\", as with a tax between them: the total can be what was paid");
  eq(two("Posted,Text,Value,Amount (USD),Dr/Cr"), "date=Posted, amount=Value, note=Text", "and a value beside an amount in dollars can be the one in the account's money");
  eq(txn("Posted,Text,Betrag,Dr/Cr,Points", "14/03/2026,Shoes,520 Ft,DR,12"), "date=Posted, amount=Points, note=Text", "an amount that can't be read isn't passed over for the points: the person is asked");
  eq(txn("Posted,Text,Amount,Deposit slip no,Dr/Cr", "14/03/2026,Shoes,520.00,100201,DR"), "date=Posted, amount=Amount, note=Text, type=Dr/Cr", "a deposit slip's number is no money in");
  eq(txn("Posted,Text,Amount (INR),Closing Balance (INR),Dr/Cr", "14/03/2026,Shoes,520.00,3880.00,DR"), "date=Posted, amount=Amount (INR), note=Text, balance=Closing Balance (INR), type=Dr/Cr", "a balance is never the amount, whatever its money");
  eq(txn("Posted,Text,Available Balance,Dr/Cr", "14/03/2026,Shoes,3880.00,DR"), "date=Posted, amount=Available Balance, note=Text", "also when nothing else is there");
  // A name counts when there is something under it.
  eq(txn("Posted,Text,Remarks,Amount", "14/03/2026,Rent December,,520.00"), "date=Posted, amount=Amount, note=Text", "an empty column isn't the note");
  eq(txn("Posted,Type,Text,Transaction Type,Amount", "14/03/2026,,Rent December,DR,520.00"), "date=Posted, amount=Amount, note=Text, type=Transaction Type", "and takes no field from one that has something");

  const hold = (headers: string, row = headers.replace(/[^,]+/g, "x")): string => show(guessHoldingColumns(file(`${headers}\n${row}\n`)));
  eq(
    hold("Transaction Date,Transaction Type,Scheme Name,Unit Price,Quantity,Amount"),
    "date=Transaction Date, action=Transaction Type, symbol=Scheme Name, price=Unit Price, units=Quantity, amount=Amount",
    "each column once: the type isn't the date, the units aren't the price",
  );
  eq(hold("Fund House,Scheme,Trade Date,Action,Units,NAV"), "date=Trade Date, action=Action, symbol=Scheme, price=NAV, units=Units", "the fund, not the house that runs it");
  eq(
    hold("symbol,isin,trade_date,exchange,trade_type,quantity,price,order_id,order_execution_time"),
    "date=trade_date, ref=order_id, action=trade_type, symbol=symbol, price=price, units=quantity",
    "names with underscores",
  );
  eq(
    hold("Run Date,Action,Symbol,Security Type,Quantity,Price ($),Commission ($),Amount ($)"),
    "date=Run Date, assetType=Security Type, action=Action, symbol=Symbol, price=Price ($), units=Quantity, fee=Commission ($), amount=Amount ($)",
    "names with a sign in them",
  );
  eq(
    hold("Stock name,Symbol,Type,Quantity,Value,Exchange Order Id,Execution date and time,Order status", "ABC LTD,ABC,BUY,10,15000,123,14-03-2024 10:22 AM,Executed"),
    "date=Execution date and time, status=Order status, ref=Exchange Order Id, action=Type, symbol=Symbol, name=Stock name, units=Quantity, amount=Value",
    "an order book with a status",
  );
}

/* ---------- the bank import on top of it ---------- */

function opts(over: Partial<TxnParseOptions> = {}): TxnParseOptions {
  return { mode: "sign", singleKind: "expense", expenseIsNegative: true, typeMap: {}, dayFirst: true, ...over };
}
const account = (id: string, name: string, currency = "INR", type: AccountType = "bank"): Account => ({ id, createdAt: T0, updatedAt: T0, name, type, currency, personId: "me" });
const context = (over: Partial<TxnImportContext> = {}): TxnImportContext => ({
  defaultAccountId: "main",
  defaultPersonId: "me",
  defaultCurrency: "INR",
  newAccountType: "bank",
  accounts: [account("main", "Main bank")],
  people: [{ id: "me", createdAt: T0, updatedAt: T0, name: "Me" }],
  categories: [] as Category[],
  transactions: [],
  accountMap: {},
  personMap: {},
  categoryMap: {},
  subcategoryMap: {},
  parseSkipped: [],
  ...over,
});
const COLS: TxnColumnMap = { date: "Date", amount: "Amount", note: "Note" };

section("[bank] rows that aren't final are left out, unless ticked (BUG-97)");
{
  const f = file("Date,Note,Amount,Status\n14/03/2024,Cafe,-10,Completed\n15/03/2024,Hotel,-300,Pending\n");
  const map = { ...COLS, status: "Status" };
  const some = toCanonicalTxnRows(f.table, map, opts({ skipStatus: new Set(["Pending"]) }));
  eq(some.rows.map((r) => r.amount).join(), "10", "the hotel's hold isn't spending yet");
  eq(some.skipped[0]!.reason, 'Its status is "Pending"', "and the list says why");
  eq(toCanonicalTxnRows(f.table, map, opts({ skipStatus: new Set() })).rows.length, 2, "ticked: both");
  eq(["Rejected", "CANCELLED", "Declined", "Pending", "Reverted", "Authorised", "In Progress", "Failed"].filter((s) => !isNotFinal(s)).join(), "", "words for a row that isn't final");
  eq(["Completed", "Settled", "Executed", "Posted", "Success", "Texas"].filter(isNotFinal).join(), "", "and for one that is");
  ok(areStatuses(["Completed", "Pending"]) && !areStatuses(["Texas", "Ohio"]) && !areStatuses([]), "a column of them");
}

section("[bank] the currency a row states (BUG-49, BUG-95)");
{
  const run = (csv: string, map: Partial<TxnColumnMap> = {}, over: Partial<TxnImportContext> = {}) => {
    const { rows } = toCanonicalTxnRows(file(csv).table, { ...COLS, ...map }, opts());
    return planTransactionImport(rows, context(over));
  };
  const dollars = run("Date,Note,Amount\n14/03/2024,Rent,-$1200.00\n15/03/2024,Tea,-30\n");
  eq(dollars.transactions.map((t) => t.amount).join(), "30", "-$1,200 isn't stored as 1,200 rupees");
  ok(dollars.skippedRows[0]!.reason.startsWith('The row is in dollars but "Main bank" is in INR'), "the row says both currencies");
  eq(run("Date,Note,Amount (GBP)\n14/03/2024,Rent,-12\n", { amount: "Amount (GBP)" }).transactions.length, 0, "nor pounds, said by the column's name");
  eq(run("Date,Note,Amount\n14/03/2024,Rent,-Rs. 1200\n15/03/2024,Tea,-\u20b930\n").transactions.length, 2, "rupee signs into a rupee account are fine");
  eq(run("Date,Note,Amount\n14/03/2024,Rent,-$12\n", {}, { accounts: [account("main", "Main bank", "CAD")] }).transactions.length, 1, "a $ can be Canadian");
  const cell = "Date,Note,Amount,Bank,Cur\n14/03/2024,Rent,-94000,Other bank,Rs\n";
  const rupees = run(cell, { account: "Bank", currency: "Cur" }, { accountMap: { "Other bank": NEW_ENTITY }, defaultCurrency: "USD" });
  eq(rupees.newAccounts[0]!.currency, "INR", "\"Rs\" in the currency column makes a new account a rupee account, not a dollar one");
  eq(rupees.assumedCurrency.size, 0, "nothing was assumed");
  const none = run(cell.replace(",Rs\n", ",x\n"), { account: "Bank", currency: "Cur" }, { accountMap: { "Other bank": NEW_ENTITY }, defaultCurrency: "USD" });
  eq(none.assumedCurrency.size, 1, "a currency that can't be read is asked for, not assumed");
}

section("[bank] CR and DR next to the amounts (BUG-65)");
{
  const f = file("Date;Note;Amount\n01/04/2024;Shoe shop;1,250.50 Dr\n02/04/2024;Payment;500.00 Cr\n").table;
  const g = guessReading(f, COLS, { dayFirst: true, debt: true });
  eq(g.by, "words", "they settle which way");
  const { rows } = toCanonicalTxnRows(f, COLS, { ...opts(), ...g.reading });
  eq(rows.map((r) => `${r.kind} ${r.amount}`).join(" | "), "expense 1250.5 | income 500", "Dr is money out, Cr money in");
}

section("[bank] a cell that is a word of the language itself (BUG-67)");
{
  const f = file("Date,Note,Amount,Bank,Who,Cat,Sub\n14/03/2024,valueOf,-5,constructor,toString,constructor,__proto__\n").table;
  const map: TxnColumnMap = { ...COLS, account: "Bank", person: "Who", category: "Cat", subcategory: "Sub" };
  const { rows } = toCanonicalTxnRows(f, map, opts());
  const plan = planTransactionImport(rows, context());
  eq(plan.transactions.length + plan.skippedRows.length, 1, "it is only text: the row is read or listed, and nothing breaks");
  eq(pick({}, "constructor"), undefined, "a map has only what was put in it");
}

/* ---------- the broker import on top of it ---------- */

section("[broker] status, future dates and currency");
{
  const f = file(
    "Date,Type,Symbol,Quantity,Price (GBP),Order status\n" +
      "14/03/2024,Buy,ABC,10,5,Executed\n15/03/2024,Buy,ABC,10,5,Rejected\n12/05/2205,Buy,ABC,10,5,Executed\n",
  );
  const cols = guessHoldingColumns(f) as ColumnMap;
  const skipStatus = new Set(["Rejected"]);
  const { rows, skippedRows } = toCanonicalRows(f.table, cols, { buy: "buy" }, { dayFirst: true, maxDate: "2027-12-23", skipStatus });
  eq(rows.length, 1, "a rejected order never happened, and the year 2205 is a typo (BUG-64, BUG-97)");
  eq(skippedRows.map((s) => `${s.row}: ${s.reason.split(" (")[0]}`).join(" | "), '2: its status is "Rejected" | 3: its date is far in the future', "each says why");
  eq(rows[0]!.currency, "GBP", "the price column's name says the currency");
  const plan = planImport(rows, {
    targetAccountId: "",
    targetPersonId: "me",
    defaultAssetClass: "equity",
    defaultCurrency: null,
    holdings: [],
    events: [],
    accounts: [],
    asOf: TODAY,
  });
  eq(plan.holdings[0]!.currency, "GBP", "so nothing has to be asked");
  const shifted = file("Date,Type,Symbol,Quantity,Price\n14/03/2024,Buy,ABC,1,000,5\n15/03/2024,Buy,ABC,10,5\n16/03/2024,Buy,ABC,10,5\n");
  const got = toCanonicalRows(shifted.table, guessHoldingColumns(shifted) as ColumnMap, { buy: "buy" }, { dayFirst: true });
  eq(got.rows.map((r) => r.units).join(), "10,10", "a comma in a quantity without quotes: that row is left out, not read as 1 unit at 0");
  const odd = file("Date,Type,Symbol,Quantity,Price\n14/03/2024,constructor,ABC,1,5\n");
  eq(toCanonicalRows(odd.table, guessHoldingColumns(odd) as ColumnMap, {}, {}).rows.length, 0, "an action called \"constructor\" is only unknown (BUG-67)");
}

done();
