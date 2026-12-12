// ns-3.44: Direct Wi-Fi links to an access point, with traffic envelopes for HTTPS.
// Use the radio energy model for the ESP32 core. Battery conversion and board loads
// are accounted for separately in the report.
#include "ns3/core-module.h"
#include "ns3/energy-module.h"
#include "ns3/internet-module.h"
#include "ns3/mobility-module.h"
#include "ns3/network-module.h"
#include "ns3/wifi-module.h"

#include <algorithm>
#include <cmath>
#include <iomanip>
#include <iostream>
#include <vector>

using namespace ns3;

namespace
{
constexpr double duration = 4 * 60 * 60;
constexpr double dtim = 3 * 0.1024;
constexpr double firstCycle = 4.0;
constexpr double leadTime = 0.020;
constexpr uint16_t port = 5050;

// Sizes are air-traffic inputs, not measured firmware traces. Small paired UDP
// packets stand in for the segmented TCP/TLS/HTTP exchange in each transaction.
constexpr uint32_t clientBytes[] = {700, 950, 650};
constexpr uint32_t serverBytes[] = {3600, 3300, 3250};

void
SendEnvelope(Ptr<Socket> socket, const Address& destination, uint32_t total)
{
    while (total > 0)
    {
        const auto size = std::min(total, 1100U);
        socket->SendTo(Create<Packet>(size), 0, destination);
        total -= size;
    }
}

void
Receive(uint64_t* received, Ptr<Socket> socket)
{
    while (auto packet = socket->Recv())
    {
        *received += packet->GetSize();
    }
}

void
ScheduleCycle(Ptr<WifiPhy> phy,
              Ptr<Socket> client,
              Ptr<Socket> server,
              const Address& accessPoint,
              const Address& station,
              double time,
              double awake)
{
    Simulator::Schedule(Seconds(time - leadTime), &WifiPhy::ResumeFromSleep, phy);
    // Model telemetry, ping and command polling as three exchanges.
    for (unsigned index = 0; index < 3U; index++)
    {
        const double offset = time + index * 0.150;
        Simulator::Schedule(Seconds(offset), &SendEnvelope, client, accessPoint, clientBytes[index]);
        Simulator::Schedule(Seconds(offset + 0.030), &SendEnvelope, server, station, serverBytes[index]);
    }
    Simulator::Schedule(Seconds(time + awake), &WifiPhy::SetSleepMode, phy, false);
}
} // namespace

int
main(int argc, char** argv)
{
    uint32_t count = 2;
    double awake = 0.45;
    bool keepAwake = false;
    bool beaconWake = true;
    bool deepSleep = false;
    CommandLine args(__FILE__);
    args.AddValue("nodes", "Number of stations in the star", count);
    args.AddValue("awake", "Application active window in seconds after the first request", awake);
    args.AddValue("keepAwake", "Keep PHY awake between requests", keepAwake);
    args.AddValue("beaconWake", "Wake for 8 ms every third AP beacon outside the HTTPS window", beaconWake);
    args.AddValue("deepSleep", "Model one boot with 3 s for association, then switch the PHY off", deepSleep);
    args.Parse(argc, argv);
    RngSeedManager::SetSeed(1);
    RngSeedManager::SetRun(1);
    NS_ABORT_MSG_IF(count < 2 || awake < 0.4 || awake > 10, "Invalid scenario");
    const double cycleTime = deepSleep ? 3.0 : firstCycle;

    NodeContainer stations;
    stations.Create(count);
    NodeContainer ap;
    ap.Create(1);
    auto channel = YansWifiChannelHelper::Default();
    YansWifiPhyHelper phy;
    phy.SetChannel(channel.Create());
    phy.Set("TxPowerStart", DoubleValue(16.0));
    phy.Set("TxPowerEnd", DoubleValue(16.0));
    WifiHelper wifi;
    wifi.SetStandard(WIFI_STANDARD_80211g);
    wifi.SetRemoteStationManager("ns3::ConstantRateWifiManager",
                                 "DataMode", StringValue("ErpOfdmRate24Mbps"),
                                 "ControlMode", StringValue("ErpOfdmRate6Mbps"));
    WifiMacHelper mac;
    Ssid ssid("sensormon");
    mac.SetType("ns3::StaWifiMac", "Ssid", SsidValue(ssid), "ActiveProbing", BooleanValue(false),
                "MaxMissedBeacons", UintegerValue(10000));
    auto staDevices = wifi.Install(phy, mac, stations);
    mac.SetType("ns3::ApWifiMac", "Ssid", SsidValue(ssid), "EnableBeaconJitter", BooleanValue(false));
    auto apDevice = wifi.Install(phy, mac, ap);

    MobilityHelper mobility;
    auto positions = CreateObject<ListPositionAllocator>();
    positions->Add(Vector(0, 0, 0));
    for (uint32_t node = 0; node < count; node++)
    {
        const double angle = 6.28318530718 * node / count;
        positions->Add(Vector(8 * std::cos(angle), 8 * std::sin(angle), 0));
    }
    mobility.SetPositionAllocator(positions);
    mobility.SetMobilityModel("ns3::ConstantPositionMobilityModel");
    mobility.Install(ap);
    mobility.Install(stations);

    InternetStackHelper network;
    network.Install(ap);
    network.Install(stations);
    Ipv4AddressHelper addresses;
    addresses.SetBase("10.7.0.0", "255.255.0.0");
    const auto apIp = addresses.Assign(apDevice).GetAddress(0);
    const auto staIp = addresses.Assign(staDevices);

    BasicEnergySourceHelper battery;
    battery.Set("BasicEnergySourceInitialEnergyJ", DoubleValue(3.7 * 2.6 * 3600.0));
    battery.Set("BasicEnergySupplyVoltageV", DoubleValue(3.3));
    const auto sources = battery.Install(stations);
    WifiRadioEnergyModelHelper radio;
    radio.Set("IdleCurrentA", DoubleValue(0.030));
    radio.Set("CcaBusyCurrentA", DoubleValue(0.030));
    radio.Set("TxCurrentA", DoubleValue(0.190));
    radio.Set("RxCurrentA", DoubleValue(0.097));
    radio.Set("SleepCurrentA", DoubleValue(0.0008));
    auto models = radio.Install(staDevices, sources);

    uint64_t serverReceived = 0;
    std::vector<uint64_t> stationReceived(count);
    auto server = Socket::CreateSocket(ap.Get(0), UdpSocketFactory::GetTypeId());
    server->Bind(InetSocketAddress(Ipv4Address::GetAny(), port));
    server->SetRecvCallback(MakeBoundCallback(&Receive, &serverReceived));
    for (uint32_t node = 0; node < count; node++)
    {
        auto client = Socket::CreateSocket(stations.Get(node), UdpSocketFactory::GetTypeId());
        client->Bind(InetSocketAddress(Ipv4Address::GetAny(), port));
        client->SetRecvCallback(MakeBoundCallback(&Receive, &stationReceived[node]));
        const auto stationPhy = DynamicCast<WifiNetDevice>(staDevices.Get(node))->GetPhy();
        const Address peer = InetSocketAddress(staIp.GetAddress(node), port);
        const Address endpoint = InetSocketAddress(apIp, port);

        // Warm up IP/ARP before the periodic traffic. Stagger the stations with a fixed offset.
        Simulator::Schedule(Seconds(1.0 + node * 0.004), &SendEnvelope, client, endpoint, 20);
        Simulator::Schedule(Seconds(1.5 + node * 0.004), &SendEnvelope, server, peer, 20);
        const double offset = 0.004 * node;
        if (!keepAwake && !deepSleep)
            Simulator::Schedule(Seconds(2.0 + offset), &WifiPhy::SetSleepMode, stationPhy, false);

        // One exchange per station over the four simulated hours.
        const double time = cycleTime + offset;
        {
            if (keepAwake || deepSleep)
            {
                for (unsigned k = 0; k < 3U; k++)
                {
                    Simulator::Schedule(Seconds(time + k * 0.150), &SendEnvelope, client, endpoint, clientBytes[k]);
                    Simulator::Schedule(Seconds(time + k * 0.150 + 0.030), &SendEnvelope,
                                        server, peer, serverBytes[k]);
                }
            }
            else
                ScheduleCycle(stationPhy, client, server, endpoint, peer, time, awake);
        }
        if (deepSleep)
            Simulator::Schedule(Seconds(time + awake), &WifiPhy::SetOffMode, stationPhy);
        // Approximate beacon listening. This is a timed wake window, not real ESP32 modem sleep.
        if (!deepSleep && !keepAwake && beaconWake)
        {
            for (double listen = 7 * dtim - 0.002; listen + 0.008 < duration; listen += dtim)
            {
                if (listen + 0.008 < time - leadTime || listen > time + awake)
                {
                    Simulator::Schedule(Seconds(listen), &WifiPhy::ResumeFromSleep, stationPhy);
                    Simulator::Schedule(Seconds(listen + 0.008), &WifiPhy::SetSleepMode, stationPhy, false);
                }
            }
        }
        // Force an energy update for the last PHY state before reporting.
        if (!deepSleep && !keepAwake)
            Simulator::Schedule(Seconds(duration - 0.001), &WifiPhy::ResumeFromSleep, stationPhy);
    }
    Simulator::Stop(Seconds(duration));
    Simulator::Run();
    std::cout << std::fixed << std::setprecision(5);
    for (uint32_t node = 0; node < std::min(2U, count); node++)
    {
        const double joules = DynamicCast<WifiRadioEnergyModel>(models.Get(node))->GetTotalEnergyConsumption();
        std::cout << "nodes=" << count << " profile=" << (node ? "outdoor" : "indoor")
                  << " duration_s=" << duration << " awake=" << awake << " keepAwake=" << keepAwake
                  << " beaconWake=" << (beaconWake && !deepSleep);
        if (deepSleep)
            std::cout << " deepSleep=1";
        std::cout << " downlink_B=" << stationReceived[node]
                  << " radio_J=" << joules << " radio_mA=" << joules * 1000 / (3.3 * duration) << '\n';
    }
    std::cout << "total_uplink_B=" << serverReceived << '\n';
    Simulator::Destroy();
}
