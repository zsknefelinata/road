"""把一批录音批量转写，输出成可直接标注的表。

用途：现场收回来的录音大多叫「新录音 7」或一串哈希，名字里没有转写。
先批量转一遍、人工核对、再把「听到的话」写进文件名，才谈得上算 CER。

跑法：  .venv\\Scripts\\python.exe batch_transcribe.py "D:////录音目录"
输出：  tab 分隔，一行一条（文件名 / 识别文本 / 语种 / 置信度 / 耗时），可直接贴进 Excel。
"""
import json, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from eval_asr import call_asr

d = sys.argv[1] if len(sys.argv) > 1 else r"C:/Users/cz717/Desktop/新建文件夹"
files = sorted(f for f in os.listdir(d) if f.lower().endswith((".m4a", ".mp3", ".wav", ".webm")))
for f in files:
    p = os.path.join(d, f)
    t0 = time.time()
    try:
        r = call_asr(p, "yue")
    except Exception as e:
        print(f + "\tERR\t" + str(e)); continue
    print("\t".join([f, r.get("text", ""), str(r.get("lang", "")), f"{r.get('confidence',0):.2f}", f"{time.time()-t0:.1f}s"]))
