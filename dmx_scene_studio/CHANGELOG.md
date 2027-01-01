# Changelog

## 0.4.0

- Plattegrond: zet armaturen en ledstrips op schaal in je ruimte, met een eigen plan als achtergrond.
- Moving heads: pan en tilt in 16 bit, richten door op de vloer te klikken of te slepen, en kalibreren per head.
- Scenes onthouden het punt waar een head naar wijst en kunnen ledstrips uit WLED Studio een preset geven.
- "Alles uit" dooft ook de ledstrips die een scene aanzette. Moving heads blijven daarbij gericht staan.
- Scenes bewaren vanuit Home Assistant via MQTT. `sensor.dmx_plattegrond` beschrijft de ruimte.

## 0.3.0

- Kleurovergangen houden de helderheid gelijk (uit te zetten per scene).
- De app stuurt nu een constant DMX-signaal, zodat spots minder haperen. De snelheid stel je in bij Instellingen.

## 0.2.1

- Na een update toont de browser meteen de nieuwe versie in plaats van bewaarde oude bestanden.

## 0.2.0

- Scenes met kleurovergang: een reeks kleuren die blijft doorlopen, gelijk op alle spots of telkens een kleur verschoven.
- Spots samen bedienen in de scene-editor: één kleur en dimmer voor alle aangevinkte spots.
- Nieuwe lamp "Alle spots" in Home Assistant zodra er twee of meer spots zijn.

## 0.1.0

- Eerste versie: scene-editor, armaturen, profielen, kanaaltester, Art-Net-uitvoer en koppeling met Home Assistant via MQTT.
