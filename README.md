# DMX Scene Studio en WLED Studio

Twee Home Assistant-apps om licht voor te bereiden, live te testen en te bewaren:

| App | Map | Handleiding |
| --- | --- | --- |
| **DMX Scene Studio**: DMX-scenes via een Art-Net-controller | `dmx_scene_studio/` | [DOCS.md](dmx_scene_studio/DOCS.md) |
| **WLED Studio**: presets en afspeellijsten voor WLED-ledstrips | `wled_studio/` | [DOCS.md](wled_studio/DOCS.md) |

## Installeren

Nodig: Home Assistant OS met de app **Mosquitto broker** en de integratie **MQTT**.

1. Ga naar **Instellingen → Apps → App store**, menu rechtsboven, **Repositories**.
2. Voeg `https://github.com/stevendeporre123/dmx-scene-studio` toe.
3. Open **DMX Scene Studio** of **WLED Studio**, kies **Installeren** en daarna **Starten**. Home Assistant bouwt de app zelf; daarvoor is internet nodig.
4. Zet **Toon in zijbalk** aan.

## Ontwikkelen

```sh
cd dmx_scene_studio
npm install
npm test
DATA_DIR=./.data MQTT_HOST=localhost npm start   # http://localhost:8099
```

WLED Studio werkt op dezelfde manier in `wled_studio/`. Zonder echte ledstrip start je er een nagebootste:

```sh
cd wled_studio
npm run mock -- 8181 Toonkast 90        # strip met 90 leds op 127.0.0.1:8181
npm run mock -- 8182 Paneel 32x8        # matrix
```
