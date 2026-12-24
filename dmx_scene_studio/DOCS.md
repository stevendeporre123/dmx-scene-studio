# DMX Scene Studio

## Vooraf

- Een Art-Net-controller op hetzelfde netwerk als Home Assistant.
- De app **Mosquitto broker** en de integratie **MQTT**. Zonder MQTT werkt de editor wel, maar verschijnen de scenes niet in Home Assistant.

## Eerste gebruik

1. Zet de controller op Art-Net en noteer zijn IP-adres. Geef hem best een vast adres in je router.
2. Open **DMX Studio** in de zijbalk, ga naar **Instellingen** en kies **Zoek controllers**, of vul het IP-adres zelf in.
3. Zet de spot op DMX-adres 1. In **Armaturen** staat "Spot 1" al klaar op dat adres, met het profiel van de Ibiza Light PAR-MINI-RGB3. Reageert hij niet, zoek dan met de **Kanaaltester** op welk kanaal hij luistert.
4. Maak een scene met **Nieuwe scene**. Met "Live op de spots" aan zie je elke wijziging meteen. Annuleren zet de vorige stand terug.

De eerste universe is 0. Een tweede spot van 7 kanalen zet je op adres 8, een derde op 15.

## Scenes met kleurovergang

Kies in de scene-editor bij **Soort** voor "Kleurovergang". Stel de kleuren in, hoe lang elke overgang duurt en hoe lang een kleur blijft staan. De reeks blijft lopen tot je een andere scene kiest of een spot los bedient. De app stuurt de overgang zelf, dus alle spots lopen gelijk. Tijdens de overgang toont Home Assistant de beginkleur van elke lamp.

"Helderheid gelijk houden" voorkomt dat het licht feller wordt bij mengkleuren zoals geel en wit. Zet het uit als je de volle lichtsterkte wilt.

Een overgang hapert minder als hij langer duurt. Blijft hij schokken, verlaag dan de DMX-snelheid bij **Instellingen**, of zet de DMX-uitgang van de controller op een vaste snelheid van 30 beelden per seconde.

## Spots samen bedienen

Met "Spots samen bedienen" aan geldt één kleur en dimmer voor alle aangevinkte spots in de scene. In Home Assistant doet `light.dmx_alle_spots` hetzelfde, buiten een scene om.

## In Home Assistant

De app maakt één apparaat "DMX Studio" met:

| Entiteit | Voorbeeld | Doel |
| --- | --- | --- |
| Scene per scene | `scene.dmx_welkom` | Oproepen vanuit dashboards en automatiseringen |
| Keuzelijst | `select.dmx_actieve_scene` | Toont de actieve scene; "Uit" dooft alles |
| Lamp per armatuur | `light.dmx_spot_1` | Los bedienen, met kleur en helderheid |
| Alle spots | `light.dmx_alle_spots` | Alle spots dezelfde kleur en helderheid geven (vanaf twee spots) |
| Master | `light.dmx_master` | Alles samen dimmen of doven |

```yaml
actions:
  - action: scene.turn_on
    target:
      entity_id: scene.dmx_welkom
```

Verander je de naam van een scene, dan blijft de entiteit-ID dezelfde. De keuzelijst gebruikt de naam.

Een scene oproepen zet de master weer aan als die uit stond. Armaturen die je in de scene uitvinkt, blijven zoals ze zijn.

## Een ander type spot

Maak in **Profielen** een profiel met de kanaaltabel uit de handleiding van de spot. De ruststand is de waarde wanneer alles uit is. Bij **Functies** kun je bereiken een naam geven, bijvoorbeeld `0 Uit; 128 Strobe`; die verschijnen als keuzelijst in de scene-editor.

## Opties

Laat de MQTT-opties leeg om de broker van Home Assistant te gebruiken. Vul ze enkel in voor een externe broker.

## Gegevens

Alles staat in de data van de app en zit dus in de back-ups van Home Assistant.
