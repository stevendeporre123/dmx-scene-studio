# DMX Scene Studio

Home Assistant-app om DMX-scenes te maken, live te testen en te bewaren via een Art-Net-controller.
De app zelf staat in `dmx_scene_studio/`, de handleiding in [DOCS.md](dmx_scene_studio/DOCS.md).

## Installeren als lokale app

1. Open in Home Assistant de gedeelde map `local_apps` (via de app Samba share; in SSH is dat `/local_apps`). Op oudere versies heet die map `addons`.
2. Kopieer de map `dmx_scene_studio` erin.
3. Ga naar **Instellingen → Apps → App store**, menu rechtsboven, **Controleer op updates**.
4. Open **DMX Scene Studio** onder de lokale apps en kies **Installeren** en daarna **Starten**. De eerste keer bouwt Home Assistant de app zelf; daarvoor is internet nodig.

## Ontwikkelen

```sh
cd dmx_scene_studio
npm install
npm test
DATA_DIR=./.data MQTT_HOST=localhost npm start   # http://localhost:8099
```
