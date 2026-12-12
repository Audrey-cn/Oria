# Running a release check in the background

[Back to the Oria homepage](../../../README.md) · [简体中文](README.zh-CN.md)

Our example project, ParcelKit 1.4, promises free standard shipping on domestic orders of $50 or more. Before releasing it, we asked Oria to run the pricing tests in the background and switched from the conversation to Workbench.

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="../../assets/oria-background-task-poster.webp" />
  <img src="../../assets/oria-background-task.gif" width="100%" alt="ParcelKit in the Companion queue, the hold-release brief in the inbox, its acknowledgement on the timeline, and the failing test in the Workbench terminal." />
</picture>

_Recorded in an earlier Electron build with a local CLI. A local test service chose the command and formatted the brief from actual Python output. Some labels are in Chinese. The receipt action is now called “Mark as received”. Compare the test name and prices, as line numbers may differ._

**Eight tests ran. Seven passed.** Orders of $49.99 and $50.01 were priced correctly. An order of exactly $50 picked up a $5 charge. Back in Companion, the inbox had the verdict **HOLD RELEASE**. In Workbench, you can compare the failing test with the free-shipping condition in `rates.py` and decide what to change.

[Inspect the Workbench capture](../../assets/oria-release-workbench.webp) · [Open the demo still](../../assets/oria-background-task-poster.webp) · [Pricing code](rates.py) · [Test cases](test_rates.py)

<details>
<summary>Reproduce the check in your own workspace</summary>

With Python 3 installed, open a new bot’s settings. Under **Execution Engine**, choose a CLI you have installed and configured. The recording uses **OpenAI CLI**. Set **Working directory** to the absolute path of `docs/demo/parcelkit`, choose **Read-Only**, save, and send this to the bot.

> Start a background task to run the shipping tests. For each failure, give me the actual and expected charge and tell me whether to ship. Leave the source as it is for review.

For a direct comparison, open the Workbench terminal in that directory and run `python3 -B -m unittest -v test_rates`. The example preserves the release candidate’s boundary error. Expect `test_free_shipping_at_50` to fail with `5 != 0`.

</details>
