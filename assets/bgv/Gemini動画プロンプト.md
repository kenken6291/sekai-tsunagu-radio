# 背景映像（BGV）用 Gemini 動画プロンプト

Gemini（gemini.google.com）で「動画を作成（Veo）」を選び、下の英文をそのまま貼り付けて作ります。
できた動画をダウンロードし、**指定のファイル名**に変えて、このフォルダ（`assets/bgv/`）に入れて GitHub にアップロードすれば、bgv.html の下の段のボタンで流れます。

## コツ（自然に見せるために）
- **カメラは固定**（三脚）にする指示を入れています。カメラが動くと、繰り返しの継ぎ目が目立つためです。
- **人・文字・ロゴは出さない**指示も入っています。
- 横長（16:9）を選んでください。8秒の動画で大丈夫です（bgv.html が前後を溶かしながら繰り返します）。
- 音は bgv.html 側で消しています（ラジオの音声と重ならないように）。
- 気に入らないときは、同じプロンプトでもう一度作ると別のものができます。

---

## 🌳 森の木漏れ日 → `forest.mp4`
```
Static tripod shot, photorealistic nature footage. A calm green forest in the early morning. Soft sunbeams stream through the leaves, gently swaying in a light breeze. Dust particles float in the light. Ferns and moss on the ground. Peaceful, slow, natural movement only. No camera movement, no people, no animals, no text. 16:9, cinematic, 4K look.
```

## 🏖 波打ち際 → `beach.mp4`
```
Static tripod shot, photorealistic. Gentle waves softly rolling onto a quiet white sand beach at golden hour. Turquoise water, foam spreading and receding on the sand. Calm sea, clear sky near the horizon. Slow, relaxing, natural movement. No camera movement, no people, no boats, no text. 16:9, cinematic, 4K look.
```

## 🏞 渓流 → `stream.mp4`
```
Static tripod shot, photorealistic. A clear mountain stream flowing over mossy rocks in a Japanese forest. Small cascades, sparkling water, green maple leaves above. Soft overcast light. Continuous calm flowing water. No camera movement, no people, no text. 16:9, cinematic, 4K look.
```

## ❄ 雪の夜 → `snow.mp4`
```
Static tripod shot, photorealistic. Snow falling softly at night in a quiet snowy village. A warm street lamp glows, snowflakes drifting slowly through the light. Snow-covered roofs and trees, warm light from a distant window. Calm and silent atmosphere. No camera movement, no people, no cars, no text. 16:9, cinematic, 4K look.
```

## 🌸 桜 → `sakura.mp4`
```
Static tripod shot, photorealistic. Cherry blossom trees in full bloom in Japan on a bright spring day. Pink petals gently falling and drifting in a soft breeze, branches swaying slightly. Blue sky, soft sunlight. Calm, slow, natural movement. No camera movement, no people, no text. 16:9, cinematic, 4K look.
```

## 🏔 星空の山 → `stars.mp4`
```
Static tripod shot, photorealistic night sky. A starry Milky Way sky slowly moving above silhouetted mountains and a calm lake that reflects the stars. Occasional faint shooting star, thin mist drifting over the water. Slow and peaceful. No camera movement, no people, no text. 16:9, cinematic, 4K look.
```

---

# 上の段のシーン（bgv.html v1.4.0 から）
今は絵で描いて動かしているシーンです。動画を置くと実写風の動画に変わり、置かなければ今までの絵のまま流れます。

## 💿 レコード → `record.mp4`
```
Static tripod shot, photorealistic close-up. A vintage turntable playing a black vinyl record, spinning slowly and steadily. The tonearm and needle resting on the record, soft light reflecting on the grooves. Warm, dim, cozy room lighting with soft bokeh in the background. Calm, retro, relaxing atmosphere. No camera movement, no people, no hands, no readable label, no text. 16:9, cinematic, 4K look.
```

## 🔥 焚き火 → `fire.mp4`
```
Static tripod shot, photorealistic. A cozy campfire burning at night in a quiet forest clearing. Warm orange flames flickering gently, glowing embers, small sparks rising slowly into the dark. Logs arranged in a circle of stones, soft firelight on the ground. Calm, warm, relaxing atmosphere. No camera movement, no people, no text. 16:9, cinematic, 4K look.
```

## 🌅 夕焼けの湖 → `lake.mp4`
```
Static tripod shot, photorealistic. A calm lake at sunset surrounded by distant mountains and forest silhouettes. The orange and pink sky reflects on the still water, gentle ripples shimmering, thin clouds drifting slowly. A few birds far away. Peaceful and slow. No camera movement, no people, no boats, no text. 16:9, cinematic, 4K look.
```

## 🌧 雨の夜の窓 → `rain.mp4`
```
Static tripod shot, photorealistic. View through a window on a rainy night. Raindrops sliding slowly down the glass, soft blurry city lights and street lamps glowing in warm colors outside (bokeh). Cozy dark room, quiet and calm mood. No camera movement, no people, no readable signs, no text. 16:9, cinematic, 4K look.
```

## 🌙 月夜の海 → `ocean.mp4`
```
Static tripod shot, photorealistic night seascape. A full moon shining above a calm ocean, a silver path of moonlight glittering on the gentle waves. Soft clouds passing slowly, stars in the dark blue sky, waves softly washing in. Quiet and peaceful. No camera movement, no people, no boats, no text. 16:9, cinematic, 4K look.
```

## 🌌 オーロラ → `aurora.mp4`
```
Static tripod shot, photorealistic. Green and purple northern lights slowly dancing across a starry night sky above snowy mountains and a frozen lake in the Arctic. Soft curtains of aurora gently waving, stars twinkling. Calm and magical atmosphere. No camera movement, no people, no text. 16:9, cinematic, 4K look.
```

---

## ファイルの置き場所（まとめ）
```
sekai-tsunagu-radio/
└─ assets/
   └─ bgv/
      ├─ record.mp4   ← レコード（無ければ絵のまま）
      ├─ fire.mp4     ← 焚き火（無ければ絵のまま）
      ├─ lake.mp4     ← 夕焼けの湖（無ければ絵のまま）
      ├─ rain.mp4     ← 雨の夜の窓（無ければ絵のまま）
      ├─ ocean.mp4    ← 月夜の海（無ければ絵のまま）
      ├─ aurora.mp4   ← オーロラ（無ければ絵のまま）
      ├─ forest.mp4
      ├─ beach.mp4
      ├─ stream.mp4
      ├─ snow.mp4
      ├─ sakura.mp4
      └─ stars.mp4
```
※ 全部そろっていなくても大丈夫です。下の段の動画が無いときはボタンが薄く表示され、自動切替でも飛ばします。上の段は動画が無ければ今まで通りの絵で流れます。
※ 1本あたり 5〜20MB ほどなら GitHub にそのまま置けます（1ファイル100MBまで）。
