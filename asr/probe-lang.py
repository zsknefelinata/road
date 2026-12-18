import time
from faster_whisper import WhisperModel
m = WhisperModel("models/small", device="cpu", compute_type="int8")
for tag, lang, prompt in [("yue", "yue", "以下是广东话口语内容。"), ("auto", None, None), ("zh", "zh", None)]:
    t = time.time()
    segs, info = m.transcribe("test-yue.mp3", language=lang, initial_prompt=prompt, beam_size=1, vad_filter=True, vad_parameters={"min_silence_duration_ms":300,"speech_pad_ms":200}, condition_on_previous_text=False, no_speech_threshold=0.6)
    text = "".join(s.text for s in segs).strip()
    print(f"{tag}: [{getattr(info,'language','')} p={getattr(info,'language_probability',0):.2f}] {text}  ({time.time()-t:.1f}s)")
