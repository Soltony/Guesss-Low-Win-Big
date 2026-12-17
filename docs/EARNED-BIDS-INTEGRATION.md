# Earned bids — partner integration guide

GuessLow gives customers **free bids** for things they do with the bank. Free bids are spent on *earned auctions*, which charge no bid service fee. Two partner systems tell GuessLow when a customer has earned free bids:

| Partner | Tells us when | Endpoint |
| --- | --- | --- |
| **Core banking** | money arrives in a customer's account from another bank | `POST /api/integrations/deposits` |
| **Core banking** | a deposit it already told us about is reversed | `POST /api/integrations/deposits/reversals` |
| **Referral app** | someone a customer referred opens or activates an account | `POST /api/integrations/referrals` |

**Send every qualifying event and let GuessLow decide what it earns.** Thresholds, the number of bids awarded, caps and expiry are configured by GuessLow operations and change without notice to you. Do not filter by amount on your side: a deposit that earns nothing today may earn something under next month's campaign. Every event you send is recorded and answered, whether or not it earned anything.

The base URL for each environment is shown in the GuessLow admin console under **Earned Bids → Integration**. The examples below use `https://guesslow.example.et`.

---

## 1. Authentication

Each partner gets its own credentials, issued by GuessLow operations. One partner's key never works on the other partner's endpoints.

### 1.1 API key (always required)

Send the key in a header on every request:

```
X-Api-Key: <your API key>
```

`Authorization: Bearer <your API key>` is accepted as well.

### 1.2 Request signature (required once GuessLow enables it)

Signing proves the body was not altered in transit, and the timestamp stops a captured request from being replayed later. GuessLow switches it on per partner by issuing you a **signing secret**. From then on, unsigned requests are refused. We recommend signing from day one.

Send two more headers:

```
X-Timestamp: <current Unix time in seconds, e.g. 1765965600>
X-Signature: <hex HMAC-SHA256 of "<X-Timestamp>.<raw request body>", keyed with your signing secret>
```

Rules:

- Sign the **exact bytes** you send as the body. Re-serialising the JSON after signing (for example with different key order or spacing) breaks the signature.
- The timestamp must be within **5 minutes** of GuessLow's clock. Keep your servers on NTP.
- The signature is lowercase hex. A `sha256=` prefix is accepted.

Shell (for testing):

```bash
BODY='{"transactionRef":"FT2612170001","phoneNumber":"0911234567","amount":6000,"currency":"ETB","sourceBank":"CBE"}'
TS=$(date +%s)
SIG=$(printf '%s' "$TS.$BODY" | openssl dgst -sha256 -hmac "$SIGNING_SECRET" -hex | sed 's/^.* //')

curl -X POST https://guesslow.example.et/api/integrations/deposits \
  -H "Content-Type: application/json" \
  -H "X-Api-Key: $API_KEY" \
  -H "X-Timestamp: $TS" \
  -H "X-Signature: $SIG" \
  --data "$BODY"
```

Java:

```java
String body = objectMapper.writeValueAsString(payload);   // send exactly this string
String ts = String.valueOf(Instant.now().getEpochSecond());
Mac mac = Mac.getInstance("HmacSHA256");
mac.init(new SecretKeySpec(signingSecret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
String signature = HexFormat.of().formatHex(mac.doFinal((ts + "." + body).getBytes(StandardCharsets.UTF_8)));
// headers: X-Api-Key, X-Timestamp: ts, X-Signature: signature
```

Node.js:

```js
const body = JSON.stringify(payload); // send exactly this string
const ts = Math.floor(Date.now() / 1000).toString();
const signature = crypto.createHmac('sha256', signingSecret).update(`${ts}.${body}`).digest('hex');
```

### 1.3 IP allowlist (optional)

GuessLow can restrict each endpoint to your outbound addresses. Send your egress IPs or CIDR ranges to GuessLow operations before go-live.

---

## 2. Deposit notification

`POST /api/integrations/deposits`, sent by **core banking**.

Call this for every incoming transfer **from another bank** into a customer account. Deposits from the bank itself, cash deposits and internal transfers do not earn free bids. GuessLow ignores them if a `sourceBank` it excludes is given, but it is cleaner not to send them.

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `transactionRef` | string | **yes** | Your unique reference for the deposit. 1–128 characters: letters, digits and `. _ : / -`. **This is the idempotency key** — see §5. |
| `phoneNumber` | string | **yes** | The account holder's Ethiopian mobile number: `0911234567`, `251911234567` or `+251911234567`. Free bids are credited to this number, and it must be the number the customer uses for the super app. A deposit without a mobile number cannot earn anything, so do not send one. |
| `amount` | number | **yes** | Amount credited, in major units (e.g. `6000` or `6000.50`). Positive. |
| `currency` | string | no | ISO code, e.g. `ETB`. A deposit in another currency is recorded but earns nothing. |
| `sourceBank` | string | no | Code or name of the sending bank, e.g. `CBE`. Up to 64 characters. |
| `accountNumber` | string | no | The receiving account. GuessLow keeps **only the last four digits**. |
| `transactionTime` | string | no | When the deposit happened, ISO-8601 (e.g. `2026-12-17T09:58:12+03:00`). |

Example request body:

```json
{
  "transactionRef": "FT2612170001",
  "phoneNumber": "0911234567",
  "amount": 6000,
  "currency": "ETB",
  "sourceBank": "CBE",
  "accountNumber": "1000123456789",
  "transactionTime": "2026-12-17T09:58:12+03:00"
}
```

Example responses (all `200 OK`):

```json
{ "eventId": "cm4x...", "status": "GRANTED", "reasonCode": null, "message": "Matched \"Deposit of 5,000 or more\".",
  "bidsGranted": 2, "expiresAt": null, "replayed": false }
```

```json
{ "eventId": "cm4y...", "status": "NOT_ELIGIBLE", "reasonCode": "BELOW_THRESHOLD",
  "message": "A deposit of 1200.00 ETB does not reach any earning tier.", "bidsGranted": 0, "expiresAt": null, "replayed": false }
```

```json
{ "eventId": "cm4z...", "status": "CAPPED", "reasonCode": "DAILY_CAP",
  "message": "Already rewarded 3 deposit(s) in the last 24 hours (limit 3).", "bidsGranted": 0, "expiresAt": null, "replayed": false }
```

---

## 3. Deposit reversal

`POST /api/integrations/deposits/reversals`, sent by **core banking**.

Call this when a deposit you already notified is reversed, recalled or charged back. GuessLow takes back the free bids it earned that the customer has **not yet played**. Bids already played stand, and the reply tells you how many there were.

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `transactionRef` | string | **yes** | The `transactionRef` of the **original deposit**. |
| `reversalRef` | string | no | Your reference for the reversal itself. Same character rules as `transactionRef`. |
| `reason` | string | no | Up to 300 characters, for GuessLow operations. |

```json
{ "transactionRef": "FT2612170001", "reversalRef": "RV2612180007", "reason": "Recalled by sending bank" }
```

Response, `200 OK`:

```json
{ "eventId": "cm4x...", "bidsGranted": 2, "bidsRevoked": 1, "bidsAlreadyUsed": 1,
  "reversedAt": "2026-12-18T07:12:44.120Z", "replayed": false }
```

Reversing the same deposit again returns the first reversal with `"replayed": true`. If GuessLow never received the original deposit, the reply is `404`. Do not retry that: there is nothing to reverse.

---

## 4. Referral — account opened or activated

`POST /api/integrations/referrals`, sent by the **referral app**.

Call this when a person referred through the NIBtera Super App opens their account, and again when that account is activated. **Only the referrer earns free bids.** The person who opened the account gets nothing from this event.

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `eventType` | string | no | `ACCOUNT_OPENED` (the default when left out) or `ACCOUNT_ACTIVATED`. Any other value is refused. |
| `referralId` | string | **yes** | Your unique id for this referral. 1–128 characters: letters, digits and `. _ : / -`. Send the **same** `referralId` on the opening and the activation call. |
| `referrerPhone` | string | **yes** | Mobile number of the customer who made the referral. Same formats as above. |
| `refereeAccountNumber` | string | **yes**, unless `refereePhone` is sent | The new account's full number, digits only. Spaces and dashes are ignored. A masked number such as `••••4321` is refused. GuessLow uses it to recognise a person referred twice. It never stores the full number: only the last four digits, and a one-way keyed fingerprint. |
| `refereePhone` | string | no | Mobile number of the person who opened the account, if you have it. When sent, GuessLow also refuses self-referrals. |
| `accountOpenedAt` | string | no | ISO-8601. Leave it out or send `null` when you do not know it. |
| `accountActivatedAt` | string | no | ISO-8601. Normally filled on the activation call. |

```json
{
  "eventType": "ACCOUNT_OPENED",
  "referralId": "REF-000123",
  "referrerPhone": "+251911234567",
  "refereeAccountNumber": "1000987654321",
  "accountOpenedAt": "2026-12-17T11:20:00+03:00",
  "accountActivatedAt": null
}
```

Rules GuessLow applies:

- **A referral earns once, on the first call GuessLow receives for it**, whether that is `ACCOUNT_OPENED` or `ACCOUNT_ACTIVATED`. A referral that only ever reaches you as activated, with no opening date, earns on its activation call. The other call for the same `referralId` is answered with the original outcome and `"replayed": true`, and nothing is granted twice.
- **A person can only be referred once.** GuessLow recognises them by `refereeAccountNumber`, or by `refereePhone` when no account number is sent. The first referral it receives for a person is the one rewarded. A later referral of the same person from anyone, under a different `referralId`, is answered `NOT_ELIGIBLE` with `reasonCode: "DUPLICATE_REFEREE"`. Send the account number the same way every time.
- Referring yourself earns nothing (`SELF_REFERRAL`). GuessLow can only check this when `refereePhone` is sent. Without it, **the referral app must not send a referral where the referrer opened the account themselves.**

---

## 5. Idempotency and retries

**Retrying is always safe.** Every event is recorded once:

- deposits on `transactionRef`
- referrals on `referralId`. Separately, only the first referral of each person earns (see §4)
- reversals on the original `transactionRef`

A retry of an event GuessLow already has returns the **original outcome** with `"replayed": true`, and nothing is granted twice. If a request times out, or you are not sure it arrived, send it again **with the same reference**. Never generate a new reference for a retry.

| HTTP status | Meaning | What to do |
| --- | --- | --- |
| `200` | Recorded, whatever it earned. Check `status` / `reasonCode`. | Done. Do not retry. |
| `400` | The payload is invalid. `field` names the problem. | Fix the payload. Do not retry unchanged. |
| `401` | API key or signature refused. | Check credentials, the signing input and your clock. |
| `403` | Your address is not on the allowlist. | Contact GuessLow operations. |
| `404` | (Reversals) the original deposit was never received. | Do not retry. |
| `413` | The body is over 16 KiB. | Send one event per request. |
| `429` | Too many requests. | Wait for `Retry-After` seconds, then retry. |
| `500` | Unexpected error. The body has a `reference` for GuessLow support. | Retry with backoff, same reference. |
| `503` | The integration is switched off, or the platform is momentarily busy (`Retry-After` is set). | Retry with backoff, same reference. |

Suggested backoff for `429`, `500`, `503` and network errors: 5 s, 30 s, 2 min, 10 min, then hourly for up to 24 hours. Alert your operations team after that.

Error bodies always have the form `{ "error": "<message>" }`, plus `field` on a `400` and `reference` on a `500` or busy `503`.

---

## 6. Outcomes

Every `200` reply to a deposit or referral carries:

| Field | Meaning |
| --- | --- |
| `eventId` | GuessLow's id for the event. Quote it when contacting support. |
| `status` | `GRANTED` (free bids added), `CAPPED` (a limit reduced the award, possibly to zero) or `NOT_ELIGIBLE` (earned nothing). |
| `reasonCode` | Why it earned less than a full award. `null` for a full grant. |
| `message` | Human-readable explanation, for logs. **Do not parse it.** Branch on `status` and `reasonCode`. |
| `bidsGranted` | Free bids added to the customer's wallet. |
| `expiresAt` | When those free bids expire (ISO-8601), or `null` if they never expire. |
| `replayed` | `true` when this was a retry of an event already recorded. |

| `reasonCode` | Meaning |
| --- | --- |
| `BELOW_THRESHOLD` | The deposit is below every earning tier. |
| `CURRENCY_MISMATCH` | The deposit is not in the programme's currency. |
| `SOURCE_OFF` | This kind of event is not earning right now, or the sending bank is excluded. |
| `PROGRAM_OFF` | Earning free bids is switched off. Events are still recorded. |
| `SELF_REFERRAL` | The referrer and the referee are the same person. Checked only when `refereePhone` is sent. |
| `DUPLICATE_REFEREE` | This person was already referred. Only the first referral earns. |
| `DAILY_CAP` | The customer reached the number of rewarded deposits allowed per 24 hours. |
| `MONTHLY_CAP` | The customer reached the number of free bids allowed per 30 days. May arrive with a partial award. |
| `REFERRAL_CAP` | The customer reached the number of rewarded referrals allowed per 30 days. |

New reason codes may be added. Treat an unknown one as "earned less than the full award".

The customer is told about free bids by GuessLow (SMS, when enabled, and in the mini-app). Partners do not need to notify them.

---

## 7. Go-live checklist

1. GuessLow operations issues your **API key** and **signing secret** through a secure channel. Never send them by email or chat.
2. Send GuessLow your **egress IP addresses**, if the allowlist is used.
3. In the test environment, send:
   - a deposit that should earn
   - one below the threshold
   - the first deposit again (expect `replayed: true`)
   - a reversal
   - for the referral app: a referral, the same referral again, its `ACCOUNT_ACTIVATED` call (expect `replayed: true`), and a second referral of the same person under a new `referralId` (expect `DUPLICATE_REFEREE`)
4. Confirm each event appears under **Earned Bids → Partner events** in the GuessLow admin console, and that the wallet under **Customer wallets** shows the right balance.
5. Agree a support contact on both sides. Quote `eventId`, or the `reference` from an error, in every support request.

### For GuessLow operations

Credentials are environment variables on the GuessLow server, one set per partner (see `.env.example`):

| Variable | Purpose |
| --- | --- |
| `CORE_BANKING_API_KEY`, `REFERRAL_APP_API_KEY` | Required to enable each endpoint. At least 24 characters. Unset means the endpoint answers `503`. |
| `CORE_BANKING_SIGNING_SECRET`, `REFERRAL_APP_SIGNING_SECRET` | Once set, that partner's requests must be signed. At least 24 characters. |
| `CORE_BANKING_ALLOWED_IPS`, `REFERRAL_APP_ALLOWED_IPS` | Comma-separated IPs or IPv4 CIDR ranges. Needs `TRUST_PROXY=true` behind a proxy that sets `X-Forwarded-For`. |

Generate a value with `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`. Restart the app after changing any of them. The rules, caps and expiry are configured in the admin console under **Earned Bids** and **Settings → Earned Bids**.

Referred customers' account numbers are matched by a keyed fingerprint derived from `SESSION_SECRET`. Changing `SESSION_SECRET` resets that memory. After the change, a person referred before it could earn a referrer free bids once more if they are referred again by account number alone.
