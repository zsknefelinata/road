import av, sys
inp = av.open("test-zh.wav")
out = av.open("test-zh.webm", "w", format="webm")
istream = inp.streams.audio[0]
ost = out.add_stream("libopus", rate=16000, layout="mono")
ost.bit_rate = 24000
for frame in inp.decode(istream):
    frame.pts = None
    for pkt in ost.encode(frame):
        out.mux(pkt)
for pkt in ost.encode(None):
    out.mux(pkt)
out.close(); inp.close()
print("ok")
