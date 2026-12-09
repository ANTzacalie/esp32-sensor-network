# Modul ESP32 pentru ξensorMon

Fiecare Wemos D1 Mini ESP32 intră în hotspot ca stație Wi-Fi și trimite
independent date la același server. Nodurile nu comunică între ele.
Hotspotul trebuie să permită accesul fiecărui nod la adresa serverului.

## Configurare și încărcare

1. Înregistrează modulul în interfața de administrator cu un CSV care conține
   coloanele `uuid,bank_id,sensor_number`. Alege un ID distinct de 32 de
   cifre hexazecimale pentru fiecare modul (de exemplu cu `openssl rand -hex 16`).
2. În `include/configuration.h` setează banca, numărul modulului, intervalele
   de citire și `UPLOAD_MS`. Copiază cele șase declarații text din blocul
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
Întreruperea Wi-Fi păstrează în RAM doar ultima citire și mișcările
acumulate. Temperatura și presiunea vin de la BMP280. AHT20 este necesar
pentru pachetul complet. Fără PIR (`HAS_SR602=false`) se trimite zero
evenimente. Valoarea în lux este o estimare până calibrezi cele două puncte
din `configuration.h` cu un luxmetru.

## Alimentare și pini

- Intrări păstrate: GPIO35 pentru LDR, GPIO27 pentru SR602, GPIO22 SDA și GPIO21 SCL.
- Ieșiri MOS propuse în `startup.h`: GPIO25 LDR, GPIO26 AHT20, GPIO32 SR602.
  Confirmă pinii și polaritatea driverului înainte de activare. Pune o
  rezistență de polarizare la poartă pentru starea sigură la reset.
- AHT20 și BMP280 împart magistrala I²C. Activează comutarea alimentării
  AHT20 numai dacă hardware-ul previne alimentarea lui prin SDA/SCL.
  Dacă împart alimentarea pe aceeași plăcuță, lasă MOS-ul AHT20 dezactivat.
- SR602 rămâne alimentat când detectarea este activă. Este ignorată
  perioada de stabilizare după pornire. BMP280 rămâne alimentat și revine
  în sleep după fiecare conversie declanșată în modul forțat.
- ESP32 folosește scalarea frecvenței CPU între 40 și 160 MHz, modem sleep și
  light sleep automat în repaus. Ceasul de repaus folosește oscilatorul
  RTC intern existent. Consumul real depinde de placă, hotspot și timpii
  aleși. Deep sleep ar întrerupe supravegherea PIR și conexiunea Wi-Fi.
