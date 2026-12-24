# DMX Scene Studio

Home Assistant-app om DMX-scenes te maken, live te testen en te bewaren via een Art-Net-controller.
De app zelf staat in `dmx_scene_studio/`, de handleiding in [DOCS.md](dmx_scene_studio/DOCS.md).

## Installeren

Nodig: Home Assistant OS met de app **Mosquitto broker** en de integratie **MQTT**.

1. Ga naar **Instellingen → Apps → App store**, menu rechtsboven, **Repositories**.
2. Voeg `https://github.com/stevendeporre123/dmx-scene-studio` toe.
3. Open **DMX Scene Studio**, kies **Installeren** en daarna **Starten**. Home Assistant bouwt de app zelf; daarvoor is internet nodig.
4. Zet **Toon in zijbalk** aan.

## Ontwikkelen

```sh
cd dmx_scene_studio
npm install
npm test
DATA_DIR=./.data MQTT_HOST=localhost npm start   # http://localhost:8099
```
