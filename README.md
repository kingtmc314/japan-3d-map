# 日本 3D 地圖 · Japan 3D Map

互動式 3D 日本地圖，資料源自 Japan Analysis（日脈通 JP Pulse, kingtmc314/japananalysis）。

- 底圖：OpenFreeMap（免 key）／Esri 衛星
- 地形：AWS Terrain Tiles (Terrarium)
- 渲染：MapLibre GL JS + deck.gl
- 模式：縣別 3D 柱狀、平面著色、純地形、車站 3D 密度；可疊加活斷層、海溝震源、鐵道車站
- 指標：30 年震度機率、地表增幅率、地盤軟弱度、車站數／密度

```
npm install && npm run dev
```
