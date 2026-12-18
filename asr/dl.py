import os
os.environ["HF_ENDPOINT"] = "https://hf-mirror.com"
from huggingface_hub import snapshot_download
p = snapshot_download("Systran/faster-whisper-small", local_dir=r"C:\Users\cz717\Desktop\-AI--main\asr\models\small")
print("OK", p)
