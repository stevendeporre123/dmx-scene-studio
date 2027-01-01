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

## Plattegrond

1. Kies **Plattegrond**, dan **Ruimte en achtergrond**, en vul de maten in. Een plan als PNG, JPG of WebP is optioneel. Bewaar een pdf eerst als afbeelding. De breedte geldt voor de hele afbeelding.
2. Zet armaturen op het plan via "Nog niet geplaatst" en sleep ze naar hun plek. Klik op een lamp voor de hoogte en de montage.
3. Voeg ledstrips toe en koppel ze aan hun toestel in de app **WLED Studio** (beide apps moeten dezelfde MQTT-broker gebruiken). De presets maak je in WLED Studio. Het plan toont de naam van de preset, niet de kleur.

Je kunt één WLED-toestel aan meerdere strips op het plan koppelen. Ze krijgen dan samen dezelfde preset.

### Moving heads

Een armatuur kan richten als zijn profiel een pan- en een tiltkanaal heeft. Kies in **Profielen** voor **Nieuw profiel** en **Begin met een moving head**, en pas de kanalen en het draaibereik aan met de handleiding. Is het strobe- of shutterkanaal in de ruststand dicht, zet de ruststand dan op de waarde voor "open".

Kies bij **Plattegrond** voor **Richten**, kies een of meer heads en klik of sleep op de vloer. **Richthoogte** is de hoogte van het punt, bijvoorbeeld 1,7 voor een gezicht. Klopt de richting niet, kies dan één head en **Kalibreren**. Dat doe je één keer per head.

Een scene onthoudt het punt, niet enkel de stand van de motoren. Verhang je een head, pas dan zijn plaats aan en kalibreer: de scenes wijzen weer juist.

### Scene met ledstrips

Kies in de scene-editor per ledstrip een preset. Annuleren zet de vorige preset terug, als de strip er een toonde.

## Scene bewaren vanuit Home Assistant

`sensor.dmx_plattegrond` bevat als attributen de ruimte, de armaturen, de ledstrips met hun presets en de scenes. Daarmee kan een automatisering of een AI-assistent een scene samenstellen:

```yaml
action: mqtt.publish
data:
  topic: dmx_studio/scene/save/set
  payload: >-
    {"name": "Welkom", "fade": 2, "show": true,
     "lights": {"Head 1": {"color": "#ff8800", "brightness": 200, "aim": [4, 2.5]}, "Spot 1": "uit"},
     "strips": {"Track": "Warm"}}
```

- `aim` is `[van links, van boven]` in meter, met eventueel de hoogte als derde getal.
- Per lamp kan ook `kelvin` (regelbaar wit) en `channels`, bijvoorbeeld `{"Gobo": 40}`.
- `effect` maakt een kleurovergang: `{"colors": ["#ff0000", "#0000ff"], "fade": 5, "hold": 0, "spread": true}`.
- Met `"show": true` wordt de scene meteen getoond. Bestaat de naam al, dan wordt die scene vervangen.
- Het attribuut `laatste_opdracht` meldt of het gelukt is, of wat er fout was.

## In Home Assistant

De app maakt één apparaat "DMX Studio" met:

| Entiteit | Voorbeeld | Doel |
| --- | --- | --- |
| Scene per scene | `scene.dmx_welkom` | Oproepen vanuit dashboards en automatiseringen |
| Keuzelijst | `select.dmx_actieve_scene` | Toont de actieve scene; "Uit" dooft alles |
| Lamp per armatuur | `light.dmx_spot_1` | Los bedienen, met kleur en helderheid |
| Alle spots | `light.dmx_alle_spots` | Alle spots dezelfde kleur en helderheid geven (vanaf twee spots) |
| Plattegrond | `sensor.dmx_plattegrond` | Beschrijft de ruimte, voor het maken van scenes |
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
