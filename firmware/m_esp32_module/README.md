# Modul ESP32 pentru ξensorMon

Fiecare Wemos D1 Mini ESP32 intră în hotspot ca stație Wi-Fi și trimite
independent date la același server. Nodurile nu comunică între ele.
Hotspotul trebuie să permită accesul fiecărui nod la adresa serverului.

## Configurare și încărcare

1. Înregistrează modulul în interfața de administrator cu un CSV care conține
   coloanele `uuid,bank_id,sensor_number`. Alege un ID distinct de 32 de
   cifre hexazecimale pentru fiecare modul (de exemplu cu `openssl rand -hex 16`).
2. În `include/configuration.h` setează banca, numărul modulului și `UPLOAD_MS`
   (4 ore implicit). Copiază cele șase declarații text din blocul
   implicit în `include/configuration.local.h` și completează Wi-Fi,
   `DEVICE_ID`, `SERVER_URL` (fără slash final) și `SNTP_SERVER`.
   Lasă `SERVER_KEY` gol pentru pachetul de pe desktop. Modul
   `SharedKey` este pentru protocolul alternativ cu `X-Sensor-Key`.
   Fișierul local este ignorat de Git.
3. Pentru serverul de pe desktop, copiază **certificatul public**
   `certificates/hotspot-ca.crt` din pachetul serverului în
   `certificates/server-ca.pem` din proiectul PlatformIO. Folosește IP-ul
   sau numele exact din certificatul serverului. Dacă adaugi sau schimbi CA,
   rulează `pio run -t clean` înainte de recompilare. Un server semnat de o
   CA publică poate folosi setul CA inclus în ESP-IDF, fără fișierul local.
4. Hotspotul trebuie să permită accesul la serverul SNTP. Pentru o rețea
   fără internet, configurează adresa unui server NTP local accesibil prin
   UDP 123. Ora este necesară pentru validitatea TLS și data citirii.
5. Compilează cu `pio run`, încarcă cu `pio run -t upload` și deschide
   jurnalul cu `pio device monitor`. Mesajul „Citire trimisa” confirmă
   acceptarea prin HTTP. Verifică banca și modulul în dashboard.

Matricea conține temperatura, presiunea, umiditatea, mișcarea și lumina,
împreună cu identificarea, timpul UTC al capturii, coordonatele opționale,
RSSI și dimensiunea în octeți a câmpurilor de măsurare din JSON.
GPS-ul se configurează manual deoarece modulul nu are receptor GPS.
Serverul acceptă RSSI și dimensiunea ca metadate suplimentare, fără a le
afișa. Pingul raportat este durata cererii HTTPS de upload.
Firmware-ul încearcă o singură încărcare pe ciclu, dacă Wi-Fi și ora sunt
disponibile. Datele unui ciclu ratat nu se reportează. Temperatura și
presiunea vin de la BMP280. Pentru senzorii absenți, umiditatea și mișcarea
sunt trimise ca JSON `null` și apar ca „—” în aplicație. Valoarea în lux este o estimare până calibrezi cele două puncte
din `configuration.h` cu un luxmetru.

## Resetare de la server

Folosește modul `ServerAuth::DeviceId` și pachetul HTTPS al platformei
care expune `GET /api/device/commands`. Înscrie fiecare ESP32 cu un
`DEVICE_ID` unic și cu aceeași bancă și același număr ca în firmware.
Modulul verifică comenzile în aceeași fereastră ca uploadul, inclusiv
când achiziția eșuează. În deep sleep, verificarea are loc imediat după
reconectarea la hotspot și sincronizarea orei, înaintea citirilor. O
comandă nouă poate sta în coadă până la următorul ciclu cu Wi-Fi disponibil.

Apasă **Informații bănci → Resetează banca**. Modulul acceptă comanda
`RESET BANK[n]` pentru banca sa, salvează ID-ul în NVS și apelează
`esp_restart()`. La următoarea pornire, după Wi-Fi și sincronizarea
orei, trimite `POST /api/device/commands/{id}/ack`. Dacă rețeaua se
întrerupe, confirmarea se reîncearcă la următorul ciclu disponibil,
fără un nou restart. O comandă de
bancă se confirmă pentru fiecare modul înscris. Sunt recunoscute și
`RESTART BANK[n]` și `RESET SENSOR[n] FROM BANK[b]`. Celelalte tipuri
de comenzi nu se execută pe ESP32 prin acest flux.

În monitorul serial, urmărește **Rebooting for command** și apoi
**Reset confirmed** cu același ID. Pentru a verifica retransmiterea,
întrerupe Wi-Fi după restart, reconectează-l și verifică la următorul
ciclu faptul că modulul confirmă comanda fără să repornească din nou.
Pentru acest test poți scurta temporar `UPLOAD_MS`.

## Alimentare și pini

- GPIO35 pentru LDR, GPIO27 pentru ieșirea SR602, GPIO22 SDA și GPIO21 SCL.
- Cu `SWITCHED_BOARD=true` (schema din 9 decembrie), GPIO25 activează
  tranzistorul NPN al LDR, iar GPIO23 activează tranzistorul NPN al PIR.
  Pentru montajul anterior cu alimentare permanentă setează
  `SWITCHED_BOARD=false`. AHT20 rămâne alimentat pe magistrala I²C.
- Pentru modulul extern (BMP280 și LDR) setează `HAS_AHT20=false` și
  `HAS_SR602=false`. Uploadul și comenzile folosesc aceleași rute HTTPS.
- Pe placa cu comutatoare, LDR pornește numai pentru citire. PIR pornește
  30 s pentru stabilizare, apoi măsoară pentru 5 s și se oprește. Numărul
  de evenimente descrie numai acea fereastră. BMP280 revine în sleep
  după fiecare conversie forțată, iar AHT20 rămâne în repaus între citiri.
- ESP32 folosește scalarea CPU între 40 și 160 MHz și light sleep
  automat. Cu `DEEP_SLEEP = false` (implicit), `WIFI_PS_MIN_MODEM` păstrează
  ESP32 asociat la hotspot între cicluri, cu treziri scurte la DTIM.

## Deep sleep cu Wi-Fi oprit

Setează `DEEP_SLEEP = true` în [configuration.h](include/configuration.h).
La fiecare ciclu, ESP32 pornește de la zero, se conectează la hotspot,
sincronizează ora prin SNTP și verifică comenzile prin HTTPS. Apoi măsoară
și încarcă datele. O comandă de resetare repornește ESP32 înainte de
achiziție. După repornire, acesta încearcă ACK-ul din NVS și continuă cu
achiziția și uploadul ciclului curent.

La sfârșitul ciclului, firmware-ul oprește Wi-Fi și menține GPIO25 și
GPIO23 în poziția de oprire pe placa cu comutatoare. Timerul RTC trezește
ESP32 după restul intervalului `UPLOAD_MS`, care include timpul petrecut
treaz. Repausul continuă între încercări chiar dacă hotspotul sau serverul
sunt indisponibile. `LIGHT_SLEEP` permite și repausul automat în timpii
morți din fereastra activă, de exemplu la stabilizarea PIR.

Pentru un test pe banc, setează temporar `UPLOAD_MS = 120000`. În
monitorul serial, urmărește mesajul **Wi-Fi off. Entering deep sleep**,
apoi verifică în dashboard noua citire după următoarea trezire. Pune o
comandă de resetare în coadă în timp ce modulul doarme și urmărește
mesajele de repornire și confirmare din secțiunea de mai sus.

Vezi [raportul energetic](../../doc/consum-energetic-sensormon.md) pentru
bugetul celor două module și simularea ns-3.
