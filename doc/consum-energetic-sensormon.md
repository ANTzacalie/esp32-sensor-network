# ξensorMon — consum energetic și autonomie la patru ore

## Rezultat

Cu o celulă 18650 de **3,7 V / 2600 mAh**, autonomia estimată este de aproximativ **13–15,5 zile** pentru ambele module, folosind consumul în repaus publicat de Espressif pentru DTIM 1–3 și un buget de **3 mA** pentru placa D1 Mini și auxiliare. Calculul pe stări dă **17,7 zile**, iar simularea ns-3 dă **17,6 zile**. Aceste din urmă rezultate presupun ferestre de ascultare scurte și oferă un scenariu mai optimist.

Cu opțiunea **deep sleep**, la aceeași baterie și același buget de placă, estimarea crește la **27,0 zile pentru modulul intern** și **27,1 zile pentru modulul extern**. Tabelul din secțiunea 4 include scenarii cu alte capacități și consumuri ale plăcii.

Modulul intern consumă puțin mai mult decât cel extern datorită senzorului PIR, a tranzistorului său și a AHT20. La o singură achiziție la patru ore, diferența estimată dintre module este de **0,007 mA** în light sleep și de **0,020 mA** în deep sleep. Valorile sunt estimări. Pentru autonomia pe placa asamblată contează în primul rând regimul hotspotului, curentul regulatorului și energia utilizabilă din celulă.

## 1. Configurația analizată

| Circuit | Modul intern | Modul extern |
| --- | --- | --- |
| Control și comunicație | Wemos D1 Mini ESP32, stație Wi-Fi | Același |
| Temperatură și presiune | BMP280 din modulul combinat | BMP280 separat, la conectorul cu șase pini |
| Lumină | LDR cu divizor comutat | LDR cu divizor comutat |
| Umiditate | AHT20 pe magistrala I²C | Nepopulat |
| Mișcare | SR602 pe GPIO27 | Nepopulat |

[Schema revizuită din 9 decembrie 2026](ESP32-D1_Senesor_NetM_Schematics.pdf) arată două comutatoare **NPN 2N2222A**. GPIO25 comandă ramura LDR prin R3 de 10 kΩ, iar GPIO23 comandă întoarcerea la masă a SR602 prin R4 de 1 kΩ. GPIO35 citește divizorul LDR, iar GPIO21 și GPIO22 sunt magistrala I²C comună. AHT20 este alimentat permanent. BMP280 execută conversii în modul forțat și revine automat în repaus. Cele două conectoare BMP280 corespund celor două variante de montaj ale nodului.

Valoarea 2600 de pe desen este interpretată drept **capacitate de 2600 mAh**. Energia nominală rezultată este 3,7 V × 2,6 Ah = **9,62 Wh**. Pentru condensatorul C1 de 100–500 µF, energia stocată la 3,7 V este ½CV² ≈ 0,68–3,42 mJ. Rolul lui este să atenueze căderile tranzitorii de tensiune. Capacitatea adăugată pentru autonomie este neglijabilă.

**Verificare înainte de testul pe baterie.** Revizia PDF prezintă VCC de la celulă, iar rețeaua VCC-3.3V a senzorilor apare separat. Pinul 3V3 al U1 este desenat fără legătură cu aceasta. Schema nu precizează nici caracteristica regulatorului, nici protecția celulei. Confirmă pe placa asamblată cum se obține 3,3 V și până la ce tensiune a celulei rămâne stabilă alimentarea în timpul unui vârf Wi-Fi. O celulă de 3,7 V nominal nu se leagă direct la pinul 3V3. Espressif recomandă o sursă de 3,3 V capabilă de cel puțin 500 mA pentru alimentarea ESP32. [Ghidul hardware Espressif](https://docs.espressif.com/projects/esp-hardware-design-guidelines/en/latest/esp32/schematic-checklist.html)

## 2. Calcul analitic la 3,3 V

Ciclul durează **14.400 s**. Modulul execută o achiziție și, cu rețeaua disponibilă, trimite telemetria, raportează pingul și consultă coada de comenzi. LDR și PIR sunt oprite în restul ciclului pe placa cu comutatoare. BMP280 revine în sleep după fiecare conversie forțată, iar AHT20 rămâne alimentat în standby. Modulul intern pornește PIR pentru 30 s de stabilizare și 5 s de observație. Numărul de evenimente reflectă numai fereastra de 5 s.

| Consumator | Calcul în ciclul de 4 ore | Intern, mA | Extern, mA |
| --- | --- | ---: | ---: |
| BMP280 | 0,72 mA pentru 16 × 70 ms. 0,1 µA în rest. | 0,000156 | 0,000156 |
| AHT20 | 0,32 mA pentru 16 × 80 ms. 0,25 µA în rest. | 0,000278 | 0 |
| LDR + tranzistor | 0,418 mA în total pentru 50 ms, cu LDR de 10 kΩ și rezistență de 10 kΩ. | 0,000001 | 0,000001 |
| SR602 + tranzistor | 0,020 mA pentru PIR și aproximativ 2,6 mA prin baza tranzistorului, timp de 35 s. | 0,006368 | 0 |
| CPU pentru achiziție | Increment de 29,2 mA peste light sleep, timp de 180 ms la intern și 40 ms la extern. | 0,000365 | 0,000081 |
| Placă și auxiliare | Buget estimat pentru consum static, inclusiv LED, USB–UART și curentul de repaus al regulatorului. | 3,000 | 3,000 |
| ESP32, repaus Wi-Fi și HTTPS | Scenariu analitic DTIM 3 detaliat mai jos. | 1,671 | 1,671 |
| **Total analitic** | **Curent mediu la 3,3 V.** | **4,678** | **4,671** |

Firmware-ul rezervă 90 ms pentru conversia BMP280 și 85 ms pentru AHT20. Aceste așteptări permit repausul CPU. Curentul BMP280 din tabel aproximează întreaga conversie cu valoarea tipică din timpul măsurării presiunii. Pentru PIR, curentul de bază estimat este (3,3 − 0,7) / 1 kΩ. Curentul SR602 și tensiunea de bază sunt ipoteze de lucru. Modulele comerciale pot include LED-uri, regulatoare și rezistențe suplimentare de pull-up. [Bosch BMP280](https://www.bosch-sensortec.com/media/boschsensortec/downloads/datasheets/bst-bmp280-ds001.pdf) · [Aosong AHT20](https://www.aosong.com/userfiles/files/media/AHT20%20%E8%8B%B1%E6%96%87%E7%89%88%E8%AF%B4%E6%98%8E%E4%B9%A6%20A0%2020201222.pdf) · [onsemi 2N2222A](https://www.onsemi.com/download/data-sheet/pdf/2n2222a-d.pdf)

### 2.1. Repausul asociat la Wi-Fi

Firmware-ul folosește automatic light sleep, între 40 și 160 MHz când CPU este activ, cu `WIFI_PS_MIN_MODEM`. Radioul se trezește în jurul semnalului DTIM pentru a asculta hotspotul. La DTIM 3 și beacon de 102,4 ms, distanța dintre treziri este de aproximativ 307,2 ms. Modelul presupune o fereastră de 8 ms din care 0,5 ms cu recepție efectivă. Pentru schimbul HTTPS de 0,47 s am alocat 8 ms TX, 30 ms RX și restul procesării. Curentul de referință este de 0,8 mA în light sleep, 30 mA activ fără TX/RX, 190 mA TX și 97 mA RX. Incrementul ferestrei HTTPS peste repaus este de aproximativ 0,0012 mA pe ciclu. [Fișa ESP32](https://www.espressif.com/sites/default/files/documentation/esp32_datasheet_en.pdf)

```text
I_ESP32 [mA] ≈ 0,8 + (30 − 0,8) × 0,008 / 0,3072
                   + (97 − 30) × 0,0005 / 0,3072
                   + ((30 − 0,8) × 0,432 + (190 − 0,8) × 0,008
                      + (97 − 0,8) × 0,030) / 14400
             ≈ 1,671 mA
```

Espressif publică **3,34 mA la DTIM 1** și **2,33 mA la DTIM 3** în automatic light sleep asociat la Wi-Fi, măsurate în condițiile lor de laborator. Aceste valori oferă repere mai prudente decât fereastra idealizată. Traficul de fundal, sincronizarea SNTP, pierderea beaconurilor, reconectările și implementarea hotspotului influențează media reală. Comenzile HTTP sunt preluate la următoarea fereastră de upload. O resetare poate aștepta până la patru ore când rețeaua funcționează, sau mai mult dacă un ciclu este ratat. După o resetare comandată, firmware-ul încearcă confirmarea imediat ce revine conexiunea. [Ghidul Espressif pentru Wi-Fi low power](https://docs.espressif.com/projects/esp-idf/en/latest/esp32/api-guides/low-power-mode/low-power-mode-wifi.html)

### 2.2. Conversia în autonomie

Pentru o celulă de 2600 mAh folosesc o fracție de energie utilizabilă de **0,80** și o eficiență a conversiei în sarcină de **0,85**. Rezultă **6,54 Wh** disponibili la sarcină. Curentul de repaus al regulatorului este inclus separat în bugetul plăcii.

```text
E_util [Wh] = 3,7 × (capacitate_mAh / 1000) × 0,80 × 0,85
P_3V3  [W]  = 3,3 × I_med [mA] / 1000
durata [zile] = E_util / (P_3V3 × 24)
```

| Scenariu | Profil | Medie la 3,3 V | Putere | 500 mAh | 2600 mAh | 5000 mAh |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Analitic, DTIM 3 | Intern | 4,678 mA | 15,44 mW | 3,40 zile | 17,66 zile | 33,96 zile |
| Analitic, DTIM 3 | Extern | 4,671 mA | 15,41 mW | 3,40 zile | 17,68 zile | 34,01 zile |
| Reper Espressif, DTIM 3 | Intern | 5,338 mA | 17,62 mW | 2,98 zile | 15,47 zile | 29,75 zile |
| Reper Espressif, DTIM 3 | Extern | 5,331 mA | 17,59 mW | 2,98 zile | 15,49 zile | 29,79 zile |
| Reper Espressif, DTIM 1 | Intern | 6,348 mA | 20,95 mW | 2,50 zile | 13,01 zile | 25,02 zile |
| Reper Espressif, DTIM 1 | Extern | 6,341 mA | 20,93 mW | 2,50 zile | 13,02 zile | 25,05 zile |

## 3. Simulare WSN cu ns-3.44

[Scenariul C++](simulation/sensormon-wsn.cc) a rulat patru ore de timp simulat într-o stea Wi-Fi cu 2, respectiv 25 de noduri la 8 m. Rata fixă pentru date este 24 Mb/s pe 802.11g. Fiecare nod face un singur schimb de telemetrie, ping și comenzi, cu 2300 B spre server și 10150 B în sens invers, plus trafic inițial. Dimensiunile sunt aproximări pentru TCP/TLS/HTTP, injectate ca datagrame UDP. Același buget radio pentru cele două profile simplifică comparația și diferența de câțiva octeți în matrice are efect redus la o transmisie la patru ore.

Simulatorul integrează energia în stările PHY, cu parametrii ESP32 și ferestre impuse de 8 ms la 307,2 ms. Rezultatele acoperă efectul cadrelor Wi-Fi, concurența și timpul în stările radio din scenariu. Fluxul TLS real, SNTP, driverul ESP32, topologia exactă a hotspotului și electronica plăcii rămân de caracterizat pe hardware. Pentru autonomie am adăugat la curentul radio bugetul de achiziție și al plăcii și am aplicat același model de baterie. [Modelul de energie ns-3](https://www2.nsnam.org/docs/release/3.44/models/singlehtml/index.html)

| Scenariu ns-3 | ESP32 intern / extern | Intern, 2600 mAh | Extern, 2600 mAh |
| --- | ---: | ---: | ---: |
| 2 noduri, DTIM 3, repaus între treziri | 1,6928 / 1,6928 mA | 17,57 zile | 17,60 zile |
| 25 de noduri, DTIM 3 | 1,6936 / 1,6936 mA | 17,57 zile | 17,59 zile |
| PHY treaz permanent, 2 noduri | 30,3822 / 30,3822 mA | 2,47 zile | 2,47 zile |
| Treziri de ascultare omise în simulator, 2 noduri | 0,8052 / 0,8052 mA | 21,67 zile | 21,70 zile |

Simularea nominală depășește calculul analitic al ESP32 cu **1,3%**, folosind aceiași curenți de stare. Reperul DTIM 3 al Espressif este cu aproximativ **38%** peste simularea radio. Diferența cuantifică efectul ipotezelor simplificate de ascultare, trafic și repaus. Rularea cu 25 de stații a livrat 58.000 B în amonte, cât s-a programat în scenariu. Cazul fără treziri de ascultare izolează costul lor în simulator și nu reprezintă un ESP32 Wi-Fi asociat continuu. În deep sleep, ESP32 pierde asocierea la hotspot.

## 4. Deep sleep cu Wi-Fi oprit

Cu `DEEP_SLEEP = true`, firmware-ul se trezește prin timerul RTC, se asociază la hotspot, obține IP, sincronizează ora prin SNTP și verifică comenzile prin HTTPS. Apoi preia citirea, încarcă datele, raportează pingul și oprește Wi-Fi. Ceasul RTC și memoria RTC rămân alimentate. Folosesc **10 µA** pentru cip în deep sleep, valoarea tipică Espressif pentru timer și memorie RTC, și păstrez **3 mA** ca buget estimativ pentru placă. Sarcina suplimentară de **6,80 µA la intern** și **0,16 µA la extern** cuprinde doar senzorii și tranzistoarele, fără CPU, care este bugetat mai jos. [Fișa ESP32, tabelul de consum](https://www.espressif.com/sites/default/files/documentation/esp32_datasheet_en.pdf#page=30) · [ESP-IDF Sleep Modes](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-reference/system/sleep_modes.html)

### 4.1. Buget pe ciclu

| Stare | Intern | Extern | Curent estimat la 3,3 V |
| --- | ---: | ---: | ---: |
| Boot, inițializare și oprirea driverului | 1 s | 1 s | 35 mA |
| Asociere Wi-Fi, DHCP, SNTP și cele trei cereri HTTPS | 5 s | 5 s | 85 mA |
| Inițializare și timpi de așteptare din achiziție, inclusiv PIR la intern | 39 s | 2 s | 5 mA |
| Procesare activă pentru senzori, separată de așteptările de mai sus | 0,18 s | 0,04 s | 30 mA |
| Așteptări suplimentare cu rețeaua asociată | 2 s | 2 s | 5 mA |
| Deep sleep pentru restul ciclului | 14.352,82 s | 14.389,96 s | 0,010 mA |
| **Media ESP32 pe ciclu** | **0,05652 mA** | **0,04341 mA** | — |

Timpii și curenții activi sunt ipoteze de calcul. Fereastra de 5 s include reconectarea, SNTP și TLS. Ea se adaugă la timpul de boot. Cei 39 s de așteptare ai modulului intern includ 35 s pentru PIR și conversiile BMP280/AHT20. Cei 5 mA în așteptare reprezintă o medie de lucru cu light sleep automat în fereastra activă și Wi-Fi asociat. Modelul compară ciclurile regulate. Execuția ocazională a unei resetări și ACK-ul după reboot adaugă o nouă conectare.

```text
I_ESP32 = (Σ(I_stare × t_stare)) / 14400
I_total = I_placă + I_senzori + I_ESP32
I_total intern = 3 + 0,006804 + 0,056523 ≈ 3,063 mA
I_total extern = 3 + 0,000157 + 0,043410 ≈ 3,044 mA
```

| Profil, cu 3 mA auxiliari | Putere la 3,3 V | 500 mAh | 2600 mAh | 5000 mAh |
| --- | ---: | ---: | ---: | ---: |
| Intern, deep sleep | 10,11 mW | 5,19 zile | **26,96 zile** | 51,85 zile |
| Extern, deep sleep | 10,04 mW | 5,22 zile | **27,14 zile** | 52,19 zile |

Cu 24 s de activitate de rețea la 85 mA la fiecare ciclu și același buget de placă, autonomia la 2600 mAh scade la **26,0 zile intern** și **26,2 zile extern**. Dacă placa și auxiliarele trag numai 1 mA în repaus, modelul ajunge la **77,7 zile intern** și **79,1 zile extern**. În calculul de bază, consumul permanent al plăcii reprezintă aproximativ 98% din curentul mediu. Măsurarea acestuia contează mai mult pentru estimare decât rafinarea duratei unui singur handshake TLS.

### 4.2. Comparație cu ns-3

Am rulat același scenariu de patru ore cu PHY în starea `OFF` între treziri. Fiecare stație are o singură fereastră de aproximativ 5 s, cu 3 s pentru asociere și trafic inițial și 2 s pentru schimbul de mesaje. Modelul radio raportează **0,01064 mA** la 2 noduri și **0,01141–0,01142 mA** la 25 de noduri. Cele 25 de stații au livrat împreună 58.000 B către server. [Rezultatele ns-3](simulation/ns3-results.txt)

Starea `OFF` are consum zero în modelul radio ns-3. Valorile de mai sus acoperă energia simulată în fereastra activă, cu cadre Wi-Fi și trafic aproximat. Pentru comparație cu calculul am adăugat separat consumul RTC pe timpul OFF, CPU la boot și în achiziție, senzorii și placa. Am înlocuit segmentul analitic de rețea de 5 s cu energia radio din ns-3. Rezultă aproximativ **27,1 zile intern** și **27,3 zile extern** la 2600 mAh cu 2 noduri. Diferența mică în autonomia totală reflectă bugetul comun de 3 mA al plăcii. Simularea tratează simplificat asocierea și schimburile de pachete. Duratele DHCP, SNTP și TLS rămân ipoteze care se verifică prin măsurare pe hotspot.

## 5. Utilizarea estimării la test

1. Măsoară curentul la bornele celulei, cu USB deconectat. Include un ciclu complet de patru ore și eșantionează suficient de des în jurul vârfurilor Wi-Fi. În deep sleep, verifică GPIO23 și GPIO25 în repaus și măsoară separat timpul până la asociere și sincronizare.
2. Compară repausul cu hotspotul în condiții normale și cu semnal slab. Repetă pentru fiecare profil. Verifică separat curentul regulatorului, LED-urilor, USB–UART și al modulelor montate.
3. Calculează puterea medie cu `sum(V_k × I_k × Δt_k) / sum(Δt_k)` și compară autonomia cu energia livrată până la oprire. Pentru eroarea relativă folosește `100 × (estimat − măsurat) / măsurat`.

Estimarea este potrivită pentru alegerea bateriei și compararea regimurilor. O țintă de autonomie pe modulul asamblat trebuie confirmată prin măsurare. Rulările se pot reproduce în ns-3.44 cu [scenariul C++](simulation/sensormon-wsn.cc) și comenzile din [rezultatele ns-3](simulation/ns3-results.txt).
