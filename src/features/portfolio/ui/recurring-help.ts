/** The ⓘ help about recurring expenses and income. Each states what the code does (domain/recurring.ts):
 *  change it in the same change as the behaviour. */
export const RECURRING_HELP = {
  switch:
    "Entries lists every single expense, income and transfer. Recurring lists what repeats: a subscription, rent, a salary. When you open the app on the day one is due, or later, it adds the entry by itself, with the due day as its date. Nothing happens while the app is closed.",
  list:
    "Tap one to see its payments, change it, pause it or stop it. Paused ones wait until you resume them. Stopped ones have ended, and stay here so that you still know what they were. " +
    "With sync on, your other devices have this list too, and a payment that two of them add is there once. A device with an older version of the app can't load your data until you update the app there, and says so.",
  total:
    "What the active ones in this list come to in an average month, in your display currency at today's exchange rates. A yearly payment counts as a twelfth, one every 3 months as a third, and a weekly one as 52 payments spread over 12 months. One that starts later counts already. Paused and stopped ones don't count. With an owner picked, a payment that is split counts with that person's equal share. This is only a guide: balances, net worth and reports go by the entries, so what is still to come counts nowhere yet.",
  owner: "Whose expense or income it is. It can be another person than the holder of the account: a subscription of Ravi's that is paid from Asha's account is Ravi's.",
  account: "The account it is paid from, or that the income goes to.",
  filter:
    "Any recurring: every payment of something that repeats, each as a row of its own, so the totals are what was really recorded in the period. Or only the payments of the ones you tick. Not recurring: all the rest. An entry you typed yourself counts as one of its payments once you said that it is the same.",
  type: "An expense takes money out of the account, and income brings money in. A transfer between two of your own accounts can't repeat by itself yet.",
  name: "What you will know it by, such as Netflix or Rent. Each entry gets it as its note. When you change the name later, payments that were added before keep the old one.",
  amount:
    "What each payment is, in the currency of the account. It is the same each time. When the price changes, change it here and pick from which payment on: the ones before stay as they were. Do that before you import the bank's file, or the payment can be there twice. For a bill that is different every time, such as electricity, add an entry by hand instead.",
  every:
    "How often it is due, counted from the first payment. One on the 31st is on the last day of a shorter month, and on the 31st again after that. When you didn't open the app for months, it adds each payment that fell due since, with its own date.",
  start:
    "The first day it is due. The app adds nothing before it, and leaves alone what you typed by hand before. With a day in the past, up to a year back, it adds each payment since then as soon as you save. The form says at the end which ones. It asks first about those that are probably in the account's balance already: the ones from before the day of its opening balance, unless that is 0, and the ones due by the day its balance was last corrected. On a card with auto-pay it asks about the account that pays the bills too, as they get higher. For a subscription you already have in your entries, pick the next day it is due.",
  end: "Only if you know when it ends, such as the last instalment of a loan. No payment is added after this day. Leave it empty for one that goes on: you can stop it at any time.",
  accountField:
    "Each payment lowers this account's balance, and with it your net worth, on the day it is due, or raises it for income. On a credit card it adds to what you owe, and to the statement that auto-pay settles. The bill itself needs no recurring payment when auto-pay is on for the card: that one records it already. The account can be somebody else's than the person's below.",
  category: "Each entry gets this category, so reports count it there, as for an entry typed by hand.",
  person:
    "Whose expense or income it is, in reports and in the filters. It can be another person than the holder of the account. Shared counts for everyone, and a split divides it equally between the people you pick.",
  from:
    "The payment from which on your change counts. The amount, account, category and person in this form are those of the payment you pick here, and what you have changed already stays as you typed it. The next payment leaves everything that is recorded as it is. One that is recorded already changes that entry and the ones after it, and with them balances and reports of those days. An entry that you changed yourself, or that your bank's file has, always stays as it is. When an account's balance was corrected after payments that would move it now, the form asks first, as that balance may be right already. The account that pays a card's bills by auto-pay counts too.",
  pause: "For a while: nothing is added until you resume it. What was due in between isn't added afterwards.",
  stop: "When it has ended: nothing is added after the day you pick. The recorded payments stay.",
  last:
    "The last day on which a payment can still be due. Today: nothing more is added, and it moves to Stopped. A later day: the payments until then are still added, and it stays under Active until the last of them. An earlier day, when it ended before and you notice it now: it moves to Stopped, recorded payments after that day stay for now, and the app asks about each one whether to delete it. Your other devices follow, and you can start it again.",
  again: "It goes on with the next day it is due. What would have been due since isn't added.",
  questions:
    "The same payment can be in your entries already, typed by hand or from your bank's file, and then the money would count twice. So the app looks for one on the same account around that day, and asks. The bank often books it some days before or after, and calls it something else. " +
    "Yes, the same: only your own entry counts. The app adds none, or deletes the one it had added, with what you changed in it. No: both count, as they are two payments. " +
    "It also asks about a payment that shouldn't be there, for example after you stopped something with an earlier day. Delete it: it goes, and balances and reports change. Keep it: it stays. " +
    "When the account's balance was corrected on that day or later, the text says by how much an answer would make it wrong. " +
    "Nothing changes until you answer. You are asked once about the same two, on any one of your devices. If you change one of them later, or close the app after an import that asked about that payment, that can come once more. When you type another one that looks like the payment after a no, the app asks about that one too. A bill that a card's auto-pay records too is asked about again with each payment that looks alike: stop the recurring one, and that ends.",
} as const;
