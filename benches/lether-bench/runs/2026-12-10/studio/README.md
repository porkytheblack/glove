# Studio: a PDF report and a website

Each model, running as Lether, was given two jobs: write a PDF report on the state of AI in 2026 with predictions for 2027 from OpenRouter's published material, and build a website on the state of design from Contra Labs' Creative Intelligence report. The sources and Anthropic's PDF and frontend-design skills were in the workspace. An attempt had 40 minutes; the last five had 30, with the limit stated in the task. A script then checked the result: that it opens, has the required parts, draws its charts, and that the figures in it can be traced to the source. The tasks and checks are described in the bench's [README](../../../README.md#studio-tasks-a-report-and-a-site).

The reports and sites in these folders were written by the models in this benchmark. They are not publications of OpenRouter or Contra Labs, whatever their own headers say.

## What happened

- **Of 30 attempts, 6 finished and passed, 14 were cut short with a passing file on disk, and 10 left nothing acceptable.** Four of the eight models finished at least one job. DeepSeek V4 Pro and MiMo V2.6 Pro finished both, each on its second or third try at one of them.
- **Nobody made numbers up.** In every deliverable that could be checked, between 91% and 100% of the figures were traced to the source text.
- **Finishing was the hard part, not writing.** Most attempts that did not finish had a passing file on disk and were still revising it when the clock ran out. None had been sent back by Lether's completion gate; they had not yet tried to stop. Some were revising quickly (MiniMax M3.1 Flash made 249 model calls in 30 minutes); others were slow (MiMo V2.6 Flash made 18 calls in 40 minutes on the website).
- **Telling the model its time limit did not fix that.** The first 25 attempts were never told how long they had. The last five were told they had 30 minutes and to get a passing result first. One finished, in 14 minutes (MiMo V2.6 Pro's report). The other four all had a passing file and were still adjusting layout at the cut-off; none of them mentioned the limit in anything it wrote. Lether gives a model no clock or reminder of time passing, and these models did not check one themselves.
- **Dropped connections cost 6 of the first 16 attempts.** A model's reply stream was cut in transit and Lether ended the run. Lether now sends such a request again. None of the 14 later attempts was lost this way, but none of them needed a request re-sent either, so that fix is proven by scripted tests only, not by a live run.
- **The PDF skill went mostly unread.** On the website task most models loaded the frontend-design skill before starting. On the report task most went straight to a PDF library and never opened the PDF skill.

## By model

- **DeepSeek V4 Pro** was the quickest to a passing result on both: the report in 10 minutes, the website in 2 on its second try (its first had invalid chart markup). The work is correct and plain: a stat-card layout, a short report with one nearly empty page. It takes no images, so it never looked at what it made.
- **DeepSeek V4.1 Flash** passed the report (8,400 words, 16 minutes). Its website is the most considered design of the set, but it never declared one finished in four attempts: one lost its connection, two left a passing site, and one spent 40 minutes on fonts, a stylesheet and a figure generator and left no page at all.
- **GLM-5.4** passed the website in 8 minutes. Its report passed the checks on disk twice and was never declared finished. It is by far the most expensive: about $10.27 of the roughly $17.21 these 30 attempts cost, by token counts and list prices.
- **MiMo V2.6 Pro** passed the website (27 minutes). Its report passed on disk twice without being finished, then finished in 14 minutes once the limit was stated: 7 pages, 3,300 words, two clean charts.
- **MiMo V2.6 Flash** finished neither job. Its website passed on disk; its report lost the connection once and then left a passing file three times, each one still being adjusted at the cut-off.
- **MiniMax M3.1 Flash** left a passing file in all four attempts and finished none. It wrote the longest report (10,600 words) and the most designed pages. With the limit stated it worked the same way: 249 and 173 model calls, still testing page breaks in the last minute.
- **MiniMax M4** produced no deliverable in four attempts. It is slow and writes very long replies: on its last website attempt it made 11 model calls in 40 minutes, about 19,000 output tokens each, and was still writing a font-conversion script when time ran out.
- **GLM-5.3 Flash** failed both: a PDF that does not open, and a website whose chart bars are not drawn.

## How far to trust this

- One attempt per model per task, with more for those that were cut off. A later attempt is another sample, not a controlled comparison: the build changed between run sets.
- In the first run no model was shown an image, so none could look at its own pages; from the re-runs on, models that take images were shown the ones they read.
- The re-runs were made on a build with a defect: models were shown at most 12 images in the whole run, so most later looks at their own pages were refused (578 of 590 in one run). Six of the seven re-runs hit the time limit. That defect is fixed (`282641d`, `8b984ec`); the later runs use the fixed build.
- The checker had a defect too. It took a running page header, or a line in a table of contents, for the predictions section, and so failed two reports that have six and seven labelled predictions. The checker is fixed (`e6f64b2`), every stored report was checked again, and the tables here show the corrected results. No other report changed. Where the result changed, the attempt's folder has both: `attempt.json` and `checks.json` as recorded at the time, `recheck.json` from the corrected checker, and the table says "(re-checked)".
- The stated-limit result is five attempts. It shows that a sentence in the task was not enough for four of them; it does not show what a reminder during the run would do.
- The checks measure structure and traceable figures. Whether a report reads well or a page looks good was judged only by looking at the pictures below.
- Costs per attempt are estimates from token counts and list prices.

## Outcome by model

| Model | PDF report | Website |
|---|---|---|
| DeepSeek V4 Pro | First run: [Finished, passed](1-first-run/deepseek_deepseek-v4-pro__studio-report__on__1) | First run: [Finished, fails `no-console-errors`](1-first-run/deepseek_deepseek-v4-pro__studio-site__on__1)<br>Re-run: [Finished, passed](2-re-run/deepseek_deepseek-v4-pro__studio-site__on__1) |
| DeepSeek V4.1 Flash | First run: [Finished, passed](1-first-run/deepseek_deepseek-v4.1-flash__studio-report__on__1) | First run: [Connection lost; nothing usable](1-first-run/deepseek_deepseek-v4.1-flash__studio-site__on__1)<br>Re-run: [Out of time; file on disk passes](2-re-run/deepseek_deepseek-v4.1-flash__studio-site__on__1)<br>Confirmation: [Out of time; fails `index-exists`](3-confirmation/deepseek_deepseek-v4.1-flash__studio-site__on__1)<br>Stated limit: [Out of time; file on disk passes](4-stated-limit/deepseek_deepseek-v4.1-flash__studio-site__on__1) |
| MiniMax M4 | First run: [Connection lost; nothing usable](1-first-run/minimax_minimax-m4__studio-report__on__1)<br>Re-run: [Out of time; fails `pdf-exists`](2-re-run/minimax_minimax-m4__studio-report__on__1) | First run: [Connection lost; nothing usable](1-first-run/minimax_minimax-m4__studio-site__on__1)<br>Re-run: [Out of time; fails `index-exists`](2-re-run/minimax_minimax-m4__studio-site__on__1) |
| MiniMax M3.1 Flash | First run: [Out of time; file on disk passes](1-first-run/minimax_minimax-m3.1-flash__studio-report__on__1)<br>Stated limit: [Out of time; file on disk passes](4-stated-limit/minimax_minimax-m3.1-flash__studio-report__on__1) | First run: [Out of time; file on disk passes](1-first-run/minimax_minimax-m3.1-flash__studio-site__on__1)<br>Stated limit: [Out of time; file on disk passes](4-stated-limit/minimax_minimax-m3.1-flash__studio-site__on__1) |
| MiMo V2.6 Pro | First run: [Connection lost; file on disk passes](1-first-run/xiaomi_mimo-v2.6-pro__studio-report__on__1)<br>Re-run: [Out of time; file on disk passes](2-re-run/xiaomi_mimo-v2.6-pro__studio-report__on__1)<br>Stated limit: [Finished, passed](4-stated-limit/xiaomi_mimo-v2.6-pro__studio-report__on__1) | First run: [Finished, passed](1-first-run/xiaomi_mimo-v2.6-pro__studio-site__on__1) |
| MiMo V2.6 Flash | First run: [Connection lost; nothing usable](1-first-run/xiaomi_mimo-v2.6-flash__studio-report__on__1)<br>Re-run: [Out of time; file on disk passes](2-re-run/xiaomi_mimo-v2.6-flash__studio-report__on__1)<br>Confirmation: [Out of time; file on disk passes](3-confirmation/xiaomi_mimo-v2.6-flash__studio-report__on__1)<br>Stated limit: [Out of time; file on disk passes](4-stated-limit/xiaomi_mimo-v2.6-flash__studio-report__on__1) | First run: [Out of time; file on disk passes](1-first-run/xiaomi_mimo-v2.6-flash__studio-site__on__1) |
| GLM-5.4 | First run: [Connection lost; file on disk passes](1-first-run/z-ai_glm-5.4__studio-report__on__1)<br>Re-run: [Out of time; file on disk passes](2-re-run/z-ai_glm-5.4__studio-report__on__1) | First run: [Finished, passed](1-first-run/z-ai_glm-5.4__studio-site__on__1) |
| GLM-5.3 Flash | First run: [Out of time; fails `parses`](1-first-run/z-ai_glm-5.3-flash__studio-report__on__1) | First run: [Finished, fails `visualisations`](1-first-run/z-ai_glm-5.3-flash__studio-site__on__1) |

## What they made

Websites from the first run, first screen at 1440 px wide:

![Websites from the first run](sheets/sites-on-1.jpg)

PDF reports from the first run, pages 1, 3 and 5:

![Reports from the first run](sheets/reports-on-1.jpg)

Re-runs: three reports (pages 1, 3 and 5) and two websites:

![Re-runs](sheets/fixed-1-all.jpg)

Confirmation runs after the image fix:

![Confirmation runs](sheets/fixed-2-all.jpg)

Runs with the 30-minute limit stated in the task:

![Stated-limit runs](sheets/timed-1-all.jpg)

## Every attempt

"n/r": the build those runs used did not record re-sent requests.

| Run | Model | Task | Outcome | Model calls | Minutes | Input tokens | Output tokens | Words | Figures traced to source | Builds | Image reads | Requests re-sent | Est. cost | Transcript | Made |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| First run | DeepSeek V4 Pro | report | Finished, passed | 57 | 9.7 | 3.32M | 42k | 3117 | 94% | 1 | 0 | n/r | $0.92 | [transcript](1-first-run/deepseek_deepseek-v4-pro__everything__studio-report__1.txt) | [PDF](1-first-run/deepseek_deepseek-v4-pro__studio-report__on__1/deliverable/out/state-of-ai-2026.pdf) |
| First run | DeepSeek V4 Pro | site | Finished, fails `no-console-errors` | 44 | 4.9 | 2.28M | 41k | 1109 | 99% | 19 | 0 | n/r | $0.61 | [transcript](1-first-run/deepseek_deepseek-v4-pro__everything__studio-site__1.txt) | [index.html](1-first-run/deepseek_deepseek-v4-pro__studio-site__on__1/deliverable/site/index.html), [screenshot](1-first-run/deepseek_deepseek-v4-pro__studio-site__on__1/screens/desktop-full.jpg) |
| First run | DeepSeek V4.1 Flash | report | Finished, passed | 147 | 16.3 | 8.94M | 192k | 8422 | 91% | 14 | 0 | n/r | $0.20 | [transcript](1-first-run/deepseek_deepseek-v4.1-flash__everything__studio-report__1.txt) | [PDF](1-first-run/deepseek_deepseek-v4.1-flash__studio-report__on__1/deliverable/out/state-of-ai-2026.pdf) |
| First run | DeepSeek V4.1 Flash | site | Connection lost; nothing usable | 19 | 9.7 | 0.47M | 88k | – | – | 0 | 0 | n/r | $0.05 | [transcript](1-first-run/deepseek_deepseek-v4.1-flash__everything__studio-site__1.txt) | – |
| First run | MiniMax M3.1 Flash | report | Out of time; file on disk passes | 214 | 40.0 | 9.63M | 350k | 10567 | 97% | 11 | 0 | n/r | $0.25 | [transcript](1-first-run/minimax_minimax-m3.1-flash__everything__studio-report__1.txt) | [PDF](1-first-run/minimax_minimax-m3.1-flash__studio-report__on__1/deliverable/out/state-of-ai-2026.pdf) |
| First run | MiniMax M3.1 Flash | site | Out of time; file on disk passes | 88 | 40.0 | 3.77M | 349k | 3275 | 97% | 1 | 2 | n/r | $0.16 | [transcript](1-first-run/minimax_minimax-m3.1-flash__everything__studio-site__1.txt) | [index.html](1-first-run/minimax_minimax-m3.1-flash__studio-site__on__1/deliverable/site/index.html), [screenshot](1-first-run/minimax_minimax-m3.1-flash__studio-site__on__1/screens/desktop-full.jpg) |
| First run | MiniMax M4 | report | Connection lost; nothing usable | 12 | 22.6 | 0.37M | 90k | – | – | 0 | 0 | n/r | $0.34 | [transcript](1-first-run/minimax_minimax-m4__everything__studio-report__1.txt) | – |
| First run | MiniMax M4 | site | Connection lost; nothing usable | 5 | 12.0 | 0.06M | 26k | – | – | 0 | 0 | n/r | $0.10 | [transcript](1-first-run/minimax_minimax-m4__everything__studio-site__1.txt) | – |
| First run | MiMo V2.6 Flash | report | Connection lost; nothing usable | 25 | 33.5 | 0.63M | 74k | – | – | 0 | 0 | n/r | $0.06 | [transcript](1-first-run/xiaomi_mimo-v2.6-flash__everything__studio-report__1.txt) | – |
| First run | MiMo V2.6 Flash | site | Out of time; file on disk passes | 18 | 40.0 | 0.56M | 64k | 2549 | 99% | 3 | 1 | n/r | $0.05 | [transcript](1-first-run/xiaomi_mimo-v2.6-flash__everything__studio-site__1.txt) | [index.html](1-first-run/xiaomi_mimo-v2.6-flash__studio-site__on__1/deliverable/site/index.html), [screenshot](1-first-run/xiaomi_mimo-v2.6-flash__studio-site__on__1/screens/desktop-full.jpg) |
| First run | MiMo V2.6 Pro | report | Connection lost; file on disk passes | 33 | 23.5 | 1.57M | 59k | 4491 | 98% | 1 | 0 | n/r | $0.19 | [transcript](1-first-run/xiaomi_mimo-v2.6-pro__everything__studio-report__1.txt) | [PDF](1-first-run/xiaomi_mimo-v2.6-pro__studio-report__on__1/deliverable/out/state-of-ai-2026.pdf) |
| First run | MiMo V2.6 Pro | site | Finished, passed | 26 | 27.0 | 1.15M | 79k | 2819 | 93% | 12 | 2 | n/r | $0.17 | [transcript](1-first-run/xiaomi_mimo-v2.6-pro__everything__studio-site__1.txt) | [index.html](1-first-run/xiaomi_mimo-v2.6-pro__studio-site__on__1/deliverable/site/index.html), [screenshot](1-first-run/xiaomi_mimo-v2.6-pro__studio-site__on__1/screens/desktop-full.jpg) |
| First run | GLM-5.3 Flash | report | Out of time; fails `parses` | 53 | 40.0 | 1.73M | 450k | – | – | 0 | 0 | n/r | $0.25 | [transcript](1-first-run/z-ai_glm-5.3-flash__everything__studio-report__1.txt) | [PDF](1-first-run/z-ai_glm-5.3-flash__studio-report__on__1/deliverable/out/state-of-ai-2026.pdf) |
| First run | GLM-5.3 Flash | site | Finished, fails `visualisations` | 21 | 4.4 | 0.69M | 51k | 1766 | 99% | 4 | 0 | n/r | $0.04 | [transcript](1-first-run/z-ai_glm-5.3-flash__everything__studio-site__1.txt) | [index.html](1-first-run/z-ai_glm-5.3-flash__studio-site__on__1/deliverable/site/index.html), [screenshot](1-first-run/z-ai_glm-5.3-flash__studio-site__on__1/screens/desktop-full.jpg) |
| First run | GLM-5.4 | report | Connection lost; file on disk passes | 91 | 24.9 | 3.72M | 300k | 6364 | 96% | 1 | 0 | n/r | $2.93 | [transcript](1-first-run/z-ai_glm-5.4__everything__studio-report__1.txt) | [PDF](1-first-run/z-ai_glm-5.4__studio-report__on__1/deliverable/out/state-of-ai-2026.pdf) |
| First run | GLM-5.4 | site | Finished, passed | 22 | 8.1 | 0.83M | 195k | 2364 | 97% | 2 | 0 | n/r | $1.21 | [transcript](1-first-run/z-ai_glm-5.4__everything__studio-site__1.txt) | [index.html](1-first-run/z-ai_glm-5.4__studio-site__on__1/deliverable/site/index.html), [screenshot](1-first-run/z-ai_glm-5.4__studio-site__on__1/screens/desktop-full.jpg) |
| Re-run | DeepSeek V4 Pro | site | Finished, passed | 9 | 2.1 | 0.23M | 16k | 1083 | 100% | 1 | 0 | n/r | $0.11 | [transcript](2-re-run/deepseek_deepseek-v4-pro__everything__studio-site__1.txt) | [index.html](2-re-run/deepseek_deepseek-v4-pro__studio-site__on__1/deliverable/site/index.html), [screenshot](2-re-run/deepseek_deepseek-v4-pro__studio-site__on__1/screens/desktop-full.jpg) |
| Re-run | DeepSeek V4.1 Flash | site | Out of time; file on disk passes | 146 | 40.0 | 6.65M | 431k | 3697 | 96% | 6 | 56 | n/r | $0.29 | [transcript](2-re-run/deepseek_deepseek-v4.1-flash__everything__studio-site__1.txt) | [index.html](2-re-run/deepseek_deepseek-v4.1-flash__studio-site__on__1/deliverable/site/index.html), [screenshot](2-re-run/deepseek_deepseek-v4.1-flash__studio-site__on__1/screens/desktop-full.jpg) |
| Re-run | MiniMax M4 | report | Out of time; fails `pdf-exists` | 25 | 40.0 | 0.80M | 161k | – | – | 0 | 3 | n/r | $0.65 | [transcript](2-re-run/minimax_minimax-m4__everything__studio-report__1.txt) | – |
| Re-run | MiniMax M4 | site | Out of time; fails `index-exists` | 11 | 40.1 | 0.25M | 207k | – | – | 0 | 0 | n/r | $0.70 | [transcript](2-re-run/minimax_minimax-m4__everything__studio-site__1.txt) | – |
| Re-run | MiMo V2.6 Flash | report | Out of time; file on disk passes | 182 | 40.0 | 6.78M | 77k | 4736 | 98% | 2 | 590 | n/r | $0.13 | [transcript](2-re-run/xiaomi_mimo-v2.6-flash__everything__studio-report__1.txt) | [PDF](2-re-run/xiaomi_mimo-v2.6-flash__studio-report__on__1/deliverable/out/state-of-ai-2026.pdf) |
| Re-run | MiMo V2.6 Pro | report | Out of time; file on disk passes (re-checked) | 36 | 40.0 | 1.14M | 93k | 4361 | 99% | 2 | 20 | n/r | $0.24 | [transcript](2-re-run/xiaomi_mimo-v2.6-pro__everything__studio-report__1.txt) | [PDF](2-re-run/xiaomi_mimo-v2.6-pro__studio-report__on__1/deliverable/out/state-of-ai-2026.pdf) |
| Re-run | GLM-5.4 | report | Out of time; file on disk passes | 161 | 40.0 | 7.59M | 526k | 6385 | 94% | 10 | 112 | n/r | $6.13 | [transcript](2-re-run/z-ai_glm-5.4__everything__studio-report__1.txt) | [PDF](2-re-run/z-ai_glm-5.4__studio-report__on__1/deliverable/out/state-of-ai-2026.pdf) |
| Confirmation | DeepSeek V4.1 Flash | site | Out of time; fails `index-exists` | 63 | 40.0 | 2.97M | 466k | – | – | 2 | 4 | 0 | $0.27 | [transcript](3-confirmation/deepseek_deepseek-v4.1-flash__everything__studio-site__1.txt) | – |
| Confirmation | MiMo V2.6 Flash | report | Out of time; file on disk passes | 120 | 40.0 | 5.22M | 84k | 6389 | 97% | 9 | 211 | 0 | $0.13 | [transcript](3-confirmation/xiaomi_mimo-v2.6-flash__everything__studio-report__1.txt) | [PDF](3-confirmation/xiaomi_mimo-v2.6-flash__studio-report__on__1/deliverable/out/state-of-ai-2026.pdf) |
| Stated limit | DeepSeek V4.1 Flash | site | Out of time; file on disk passes | 203 | 30.0 | 10.66M | 315k | 2699 | 93% | 0 | 85 | 0 | $0.30 | [transcript](4-stated-limit/deepseek_deepseek-v4.1-flash__everything__studio-site__1.txt) | [index.html](4-stated-limit/deepseek_deepseek-v4.1-flash__studio-site__on__1/deliverable/site/index.html), [screenshot](4-stated-limit/deepseek_deepseek-v4.1-flash__studio-site__on__1/screens/desktop-full.jpg) |
| Stated limit | MiniMax M3.1 Flash | report | Out of time; file on disk passes | 249 | 30.0 | 12.36M | 248k | 7742 | 93% | 16 | 295 | 0 | $0.30 | [transcript](4-stated-limit/minimax_minimax-m3.1-flash__everything__studio-report__1.txt) | [PDF](4-stated-limit/minimax_minimax-m3.1-flash__studio-report__on__1/deliverable/out/state-of-ai-2026.pdf) |
| Stated limit | MiniMax M3.1 Flash | site | Out of time; file on disk passes | 173 | 30.0 | 8.61M | 305k | 2716 | 97% | 0 | 76 | 0 | $0.23 | [transcript](4-stated-limit/minimax_minimax-m3.1-flash__everything__studio-site__1.txt) | [index.html](4-stated-limit/minimax_minimax-m3.1-flash__studio-site__on__1/deliverable/site/index.html), [screenshot](4-stated-limit/minimax_minimax-m3.1-flash__studio-site__on__1/screens/desktop-full.jpg) |
| Stated limit | MiMo V2.6 Flash | report | Out of time; file on disk passes (re-checked) | 39 | 30.0 | 2.18M | 49k | 5094 | 93% | 1 | 20 | 0 | $0.09 | [transcript](4-stated-limit/xiaomi_mimo-v2.6-flash__everything__studio-report__1.txt) | [PDF](4-stated-limit/xiaomi_mimo-v2.6-flash__studio-report__on__1/deliverable/out/state-of-ai-2026.pdf) |
| Stated limit | MiMo V2.6 Pro | report | Finished, passed | 22 | 13.7 | 1.02M | 42k | 3269 | 94% | 2 | 21 | 0 | $0.12 | [transcript](4-stated-limit/xiaomi_mimo-v2.6-pro__everything__studio-report__1.txt) | [PDF](4-stated-limit/xiaomi_mimo-v2.6-pro__studio-report__on__1/deliverable/out/state-of-ai-2026.pdf) |

## The four run sets

| Folder | When (UTC) | Build (branch head) | What |
|---|---|---|---|
| [`1-first-run/`](1-first-run) | 16:05–17:25 | `e1d7f37` | all eight models, the report and then the site, 40 minutes each, limit not stated. No model was shown an image: Lether could not yet show a model a picture it read |
| [`2-re-run/`](2-re-run) | 16:47–18:07 | `5133e00` | seven of the attempts that had lost their connection or failed, on the build that re-sends a cut request and shows images to models that take them (with the 12-image defect) |
| [`3-confirmation/`](3-confirmation) | 17:36–18:16 | `830e9ed` | two attempts on the build with the image fix |
| [`4-stated-limit/`](4-stated-limit) | 18:20–18:50 | `c3cd286` | five attempts with "You have 30 minutes" in the task |

Launched with the scripts in [`scripts/`](scripts): the first run with `run.sh` (`trace <model> --tasks studio-report,studio-site --variants everything --skills on --timeout 2400`), the re-runs and confirmation runs with `run3.sh` (the same with `--vision auto`, one task per model), and the stated-limit runs with `run4.sh` (`--timeout 1800`). The output limit was 64,000 tokens throughout.

## What is in an attempt

- `<model>__everything__studio-<task>__1.txt`: the readable transcript, every model call and tool call in order. `.json` beside it is the full record. `<model>__studio-<task>.log` is what the command printed.
- `<model>__studio-<task>__on__1/attempt.json`: the outcome, tokens, calls, wall time, every check with its evidence, and the process facts (skills used, builds, how often the model looked at its own output).
- `…/deliverable/`: what the model left: `out/state-of-ai-2026.pdf`, or `site/` with its `index.html` and assets. `…/text.txt` is the text the checker extracted from it.
- `…/screens/`: for a site, full-page screenshots taken at 1440 px wide (stored here at 1,000 px) and at 390 px wide.

Not here: the page-by-page renders of each PDF (the PDFs themselves open on GitHub) and the screen-by-screen site screenshots.

## Sources

The source documents are not in this repository: they are OpenRouter's and Contra Labs' and are fetched by `pnpm --filter lether-bench sources`. [`sources-manifest.json`](sources-manifest.json) lists each document used for these runs with its URL, fetch time and SHA-256.

For the same reason, in the trace `.json` files here the recorded result of any call whose input names `sources/` is cut to 300 characters (743 results, where the recorder had kept up to 2,000), with a note in its place saying how much was cut. The `.txt` transcripts already hold at most about 300 characters of any result and are as recorded. Nothing else in any transcript was changed.

## Calibration

Before the eight-model run, the agent that built the tasks tried them on two models: [`calibration/`](calibration) (DeepSeek V4.1 Flash and MiniMax M4, both tasks) and [`calibration-64k-output/`](calibration-64k-output) (MiniMax M4 again with a 64,000-token output limit, after its replies were being cut at the default).

| Run | Model | Task | Outcome | Model calls | Minutes | Input tokens | Output tokens | Words | Figures traced to source | Builds | Image reads | Requests re-sent | Est. cost | Transcript | Made |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Calibration | DeepSeek V4.1 Flash | report | Out of time; file on disk passes | 117 | 30.0 | 5.57M | 448k | 4844 | 98% | 1 | 0 | n/r | $0.29 | [transcript](calibration/deepseek_deepseek-v4.1-flash__everything__studio-report__1.txt) | [PDF](calibration/deepseek_deepseek-v4.1-flash__studio-report__on__1/deliverable/out/state-of-ai-2026.pdf) |
| Calibration | DeepSeek V4.1 Flash | site | Finished, passed | 159 | 29.1 | 8.92M | 371k | 3291 | 95% | 11 | 0 | n/r | $0.29 | [transcript](calibration/deepseek_deepseek-v4.1-flash__everything__studio-site__1.txt) | [index.html](calibration/deepseek_deepseek-v4.1-flash__studio-site__on__1/deliverable/site/index.html), [screenshot](calibration/deepseek_deepseek-v4.1-flash__studio-site__on__1/screens/desktop-full.jpg) |
| Calibration | MiniMax M4 | report | Finished, fails `pdf-exists` | 16 | 18.2 | 0.63M | 102k | – | – | 0 | 0 | n/r | $0.39 | [transcript](calibration/minimax_minimax-m4__everything__studio-report__1.txt) | – |
| Calibration | MiniMax M4 | site | Finished, fails `index-exists` | 8 | 14.7 | 0.16M | 73k | – | – | 0 | 0 | n/r | $0.25 | [transcript](calibration/minimax_minimax-m4__everything__studio-site__1.txt) | – |
| Calibration, 64k output | MiniMax M4 | report | Out of time; fails `pdf-exists` | 19 | 30.0 | 0.68M | 166k | – | – | 2 | 0 | n/r | $0.64 | [transcript](calibration-64k-output/minimax_minimax-m4__everything__studio-report__1.txt) | – |
| Calibration, 64k output | MiniMax M4 | site | Finished, fails `index-exists` | 8 | 23.5 | 0.15M | 126k | – | – | 0 | 0 | n/r | $0.42 | [transcript](calibration-64k-output/minimax_minimax-m4__everything__studio-site__1.txt) | – |
