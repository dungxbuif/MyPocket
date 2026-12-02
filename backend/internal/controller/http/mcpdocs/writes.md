# Writing safely

## Before writing

Read the current record. If the owner did not state the amount, wallet or date, show the change and ask.

## Idempotency keys

Tools that take `idempotency_key` replay the first result when the same key and arguments are sent again.
Use one new key per intended write. After a timeout or a lost response, repeat with the **same** key and the
**same** arguments. Reusing a key for different content returns a conflict. The key is never stored in the
record itself.

Each tool description ends with a `Retry:` line. When it says **NOT replay-safe**, repeating can write twice:
read the data back first.

## Versions

`transactions.update`, `.delete`, `.travel.update` and `.transfer.update`/`.delete` require `expected_version`.
For a transfer use the higher version of its two legs. A 409 means someone else changed the record, often the
owner in the app: read it again and ask before applying your change.

## Replacement

`transactions.update` and `transactions.transfer.update` replace content. Send back every field you want to
keep. Send `null` for `note` or `jar_id` only when the owner wants it removed.

## Correcting a balance

1. `wallets.list`, take `current_balance`.
2. Difference = real balance − `current_balance`. If it is 0, stop.
3. `transactions.adjustment` with `amount` = the absolute difference and `direction` `increase` or `decrease`,
   plus a new `idempotency_key`.
