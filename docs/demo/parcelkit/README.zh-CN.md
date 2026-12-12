# 在后台跑一次发布检查

[返回 Oria 中文首页](../../../README.zh-CN.md) · [English](README.md)

ParcelKit 是一个运费计算示例。1.4 版规定，境内标准配送满 50 美元免运费。我们把发版检查交给伴侣，在测试跑完前切回了工作台。

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="../../assets/oria-background-task-poster-zh.webp" />
  <img src="../../assets/oria-background-task-zh.gif" width="100%" alt="ParcelKit 检查进入后台队列，收件箱收到暂缓发布的简报，时间线记录签收，工作台终端复现同一个失败。" />
</picture>

_这是早期版本的 Electron 实机录屏。使用本机 CLI，本地测试服务指定命令，并根据 Python 进程的实际输出整理简报。录屏里的「签收结果」在当前版本叫「标为已收到」。复现时请核对测试名称和金额，代码行号可能不同。_

**8 项测试，7 项通过。** 49.99 和 50.01 美元的订单都算对了，恰好 50 美元的订单却多收了 5 美元。回到伴侣，待签收的简报写着 **HOLD RELEASE**。在工作台里可以对照失败用例和 `rates.py` 里的免邮条件，决定该改哪一行。

[查看工作台原图](../../assets/oria-release-workbench.webp) · [查看演示静帧](../../assets/oria-background-task-poster-zh.webp) · [运费计算代码](rates.py) · [测试用例](test_rates.py)

<details>
<summary>在自己的工作台复现这次检查</summary>

装好 Python 3，打开一个新 Bot 的设置，在「执行引擎」里选已安装并配置好的本机 CLI。录制时选的是「OpenAI CLI」。「工作目录」填写 `docs/demo/parcelkit` 的绝对路径，权限选「只读」，保存后就可以派活。

> 在后台跑一遍运费测试。列出失败的用例、实际收费和预期收费，告诉我这个版本能不能发。保留源码，等我来改。

也可以在工作台终端进入该目录，运行 `python3 -B -m unittest -v test_rates`。示例保留了录制时的边界错误，预期会看到 `test_free_shipping_at_50` 失败并返回 `5 != 0`。

</details>
