# Examples

Small, complete programs to copy from. They use only what comes with Node.js 18+ or Python 3.9+, and
they run against the sandbox without editing. They're run on every change, so they work.

```bash
npm install && npm run sandbox       # one terminal
node examples/node/book-a-bay.mjs    # another
```

| Example | Shows |
| --- | --- |
| [node/book-a-bay.mjs](node/book-a-bay.mjs) · [python/book_a_bay.py](python/book_a_bay.py) | Find a bay the truck fits, book it, wait for the operator |
| [node/send-truck-data.mjs](node/send-truck-data.mjs) | Send trips and battery levels, so the depot plan charges each truck in time |
| [node/webhook-receiver.mjs](node/webhook-receiver.mjs) | Receive webhooks, check they're genuine, ignore repeats |

For a real fleet, set `DEPOTCHARGE_URL` (`https://your-deployment/api`) and `DEPOTCHARGE_KEY`.

The guide: [Connect your fleet management system](../docs/integrate.md).
