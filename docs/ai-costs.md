# AI cost per drawing

Estimated 2026-12-08 for the look → lift → check flow in `worker/magic.ts`. Decision that day: the cost is fine for now; no changes made.

Prices come from Cloudflare's published pages. Retry rates, hedge rates and token counts are assumptions, because the Worker doesn't log usage. Check prices again before relying on this.

## Per drawing

| Case | Cost | Neurons |
|---|---:|---:|
| Best: one look, one draw, one check | $0.0195 | 1,768 |
| **Typical: 1.35 tries, 15% of draws hedged** | **$0.0294** | 2,675 |
| Worst the code allows: all retries, hedges and backups | $0.250 | 22,740 |
| Each extra character on the page (typical) | +$0.0283 | 2,577 |
| R2, Durable Objects, Worker | ~$0.00002 | |

The sample photos averaged 1.25 characters each, so about $0.036 per photo.

## Per call

| Call | Model | Price | Per call |
|---|---|---|---:|
| Look | `inkling-2-small` | $0.30/M tokens in, $1.00/M out | ~$0.0012 |
| Lift | `flux-2-klein-9b` | $0.015 first output MP, $0.002 per input MP | $0.0170 |
| Check and rig | `inkling-2-small` | as above | ~$0.0013 |
| Look backup | `llama-4-scout-17b-16e-instruct` | $0.27/M in, $0.85/M out | up to $0.0024 |
| Lift backup | `flux-2-dev`, 25 steps | $0.00021 per input tile per step, $0.00041 per output tile per step | ~$0.062 |

Lifting is about 90% of the cost. Hedged and timed-out calls are assumed to be billed. Scribbles skip the lift.

## Per month

Typical one-character drawings, spread evenly, including the $5 Workers Paid plan:

| Drawings | Bill |
|---:|---:|
| 100 | ~$5 |
| 1,000 | ~$31 |
| 10,000 | ~$296 |

## Limits

- **Free allowance:** 10,000 Neurons a day (worth $0.11, about 3.7 typical drawings). Resets at 00:00 UTC, no rollover. After that, $0.011 per 1,000 Neurons.
- **`inkling-2-small` needs Workers Paid** or prepaid AI Gateway credits.
- **Rate limit:** 20 requests a minute for `inkling-2-small` on Workers Paid, 50 with prepaid AI Gateway credits. A drawing needs at least two, so about 10 drawings a minute across all villages before results get worse.
- **Daily caps** (`worker/limits.ts`, 4,000 points overall): about $29 on a full day of normal drawings. Theoretical maximum about $316, if someone calls only `/lift` and every retry and backup fires.

## Ways to cut cost (untested)

1. **Try `flux-2-klein-4b` first**, and `flux-2-klein-9b` only when the check scores below 7. 4B is ~$0.0014 per draw. Using 4B alone would bring a typical drawing to ~$0.005; with escalation it depends on how often 4B passes. Risk: messy or taped drawings. Test on the sample photos first.
2. **Fewer speculative calls:** raise `HEDGE_MS` from 11s to 20-25s (~12% saved, slower worst case), lower `MAX_TRIES` to 2 (~24% saved, slightly less faithful), and drop `flux-2-dev` or cut its steps (worst case falls by more than 65%).
3. **Don't lift friends automatically:** saves ~$0.028 per extra character. They are paid for even when thrown away for scoring below 7.
4. **Cheaper checking:** less reasoning, or `gemma-4-26b-a4b-it` ($0.10/M in, $0.30/M out). Only ~5-7% on its own; matters more after step 1.

## Sources

- https://developers.cloudflare.com/workers-ai/platform/pricing/
- https://developers.cloudflare.com/workers-ai/platform/limits/
- https://developers.cloudflare.com/workers-ai/models/
- https://developers.cloudflare.com/workers/platform/pricing/
- https://developers.cloudflare.com/durable-objects/platform/pricing/
- https://developers.cloudflare.com/r2/pricing/
