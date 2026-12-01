import { useState, useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Loader2,
  CheckCircle,
  XCircle,
  Save,
  Plug,
  Server,
} from "lucide-react";
import { toast } from "sonner";
import {
  getTallyConfig,
  saveTallyConfig,
  testTallyConnection,
  type TallyConfig,
} from "@/services/tallyService";

export function TallySettings() {
  const [config, setConfig] = useState<TallyConfig>({
    host: "localhost",
    port: 9000,
    company_name: "",
    is_enabled: false,
    use_edge_relay: true,
    buyer_gstin: "",
    buyer_address: "",
    buyer_state: "",
    buyer_pincode: "",
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState<
    "idle" | "success" | "error"
  >("idle");
  const [connectionMessage, setConnectionMessage] = useState("");

  useEffect(() => {
    loadConfig();
  }, []);

  const loadConfig = async () => {
    setLoading(true);
    try {
      const existingConfig = await getTallyConfig();
      if (existingConfig) {
        setConfig(existingConfig);
      }
    } catch (err) {
      console.error("Failed to load Tally config:", err);
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const success = await saveTallyConfig(config);
      if (success) {
        toast.success("Tally configuration saved!");
      } else {
        toast.error("Failed to save configuration");
      }
    } catch (err) {
      toast.error("Error saving configuration");
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async () => {
    setTesting(true);
    setConnectionStatus("idle");
    setConnectionMessage("");
    try {
      const result = await testTallyConnection(config);
      setConnectionStatus(result.success ? "success" : "error");
      setConnectionMessage(result.message);
      if (result.success) {
        toast.success("Connected to TallyPrime!");
      } else {
        toast.error(result.message);
      }
    } catch (err: any) {
      setConnectionStatus("error");
      setConnectionMessage(err.message || "Connection failed");
      toast.error("Connection test failed");
    } finally {
      setTesting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Connection Settings */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Server className="h-5 w-5 text-blue-500" />
            TallyPrime Connection
          </CardTitle>
          <CardDescription>
            Configure connection to TallyPrime HTTP server. Ensure TallyPrime is
            running with HTTP server enabled.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between rounded-lg border p-4">
            <div>
              <Label className="text-base font-medium">
                Enable Tally Integration
              </Label>
              <p className="text-sm text-muted-foreground">
                Activate TallyPrime sync and voucher creation
              </p>
            </div>
            <Switch
              checked={config.is_enabled}
              onCheckedChange={(checked) =>
                setConfig({ ...config, is_enabled: checked })
              }
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-2">
              <Label htmlFor="tally-host">Host or HTTPS Tunnel URL</Label>
              <Input
                id="tally-host"
                value={config.host}
                onChange={(e) => setConfig({ ...config, host: e.target.value })}
                placeholder="localhost or https://tally.example.com"
              />
              <p className="text-[11px] text-muted-foreground">
                Use <code>localhost</code> for local HTTP or an{" "}
                <code>https://</code> tunnel URL for cloud deployments.
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="tally-port">Port (HTTP only)</Label>
              <Input
                id="tally-port"
                type="number"
                value={config.port}
                onChange={(e) =>
                  setConfig({
                    ...config,
                    port: parseInt(e.target.value) || 9000,
                  })
                }
                placeholder="9000"
                disabled={config.host.trim().toLowerCase().startsWith("https://")}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="tally-company">Company Name</Label>
              <Input
                id="tally-company"
                value={config.company_name}
                onChange={(e) =>
                  setConfig({ ...config, company_name: e.target.value })
                }
                placeholder="Your Company Name in Tally"
              />
            </div>
          </div>

          {/* Server Relay Option */}
          <div className="flex items-center justify-between rounded-lg border p-4">
            <div>
              <Label className="text-sm font-medium">
                Use Secure Server Relay (<code>tally-proxy</code>)
              </Label>
              <p className="text-xs text-muted-foreground">
                Routes <code>https://</code> requests via Supabase Edge Function so bridge tokens &amp; GSP API keys never touch the browser.
              </p>
            </div>
            <Switch
              checked={config.use_edge_relay !== false}
              onCheckedChange={(checked) =>
                setConfig({ ...config, use_edge_relay: checked })
              }
            />
          </div>

          {/* Institution Buyer GST / E-Invoice Details */}
          <div className="rounded-lg border p-4 space-y-3">
            <div>
              <Label className="text-sm font-medium">
                Institution GST / E-Invoice Buyer Details
              </Label>
              <p className="text-xs text-muted-foreground">
                Used to populate BuyerDtls (GSTIN, State Code, Pincode) in GST E-Invoice JSON &amp; IRP requests.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="space-y-1">
                <Label htmlFor="buyer-gstin" className="text-xs">Institution GSTIN</Label>
                <Input
                  id="buyer-gstin"
                  value={config.buyer_gstin || ""}
                  maxLength={15}
                  onChange={(e) =>
                    setConfig({ ...config, buyer_gstin: e.target.value.toUpperCase() })
                  }
                  placeholder="29ABCDE1234F1Z5"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="buyer-state" className="text-xs">State</Label>
                <Input
                  id="buyer-state"
                  value={config.buyer_state || ""}
                  onChange={(e) =>
                    setConfig({ ...config, buyer_state: e.target.value })
                  }
                  placeholder="Karnataka"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="buyer-pincode" className="text-xs">Pincode</Label>
                <Input
                  id="buyer-pincode"
                  value={config.buyer_pincode || ""}
                  maxLength={6}
                  onChange={(e) =>
                    setConfig({ ...config, buyer_pincode: e.target.value.replace(/\D/g, "") })
                  }
                  placeholder="560001"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="buyer-address" className="text-xs">Address</Label>
                <Input
                  id="buyer-address"
                  value={config.buyer_address || ""}
                  onChange={(e) =>
                    setConfig({ ...config, buyer_address: e.target.value })
                  }
                  placeholder="Campus Road"
                />
              </div>
            </div>
          </div>

          {typeof window !== "undefined" &&
            window.location.protocol === "https:" &&
            !config.host.trim().toLowerCase().startsWith("https://") && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-300">
                Browser security (Mixed Content + CORS) blocks direct{" "}
                <code>http://localhost</code> calls from an HTTPS site. To sync
                live from this web URL, expose Tally via an HTTPS reverse proxy
                / Cloudflare Tunnel (with CORS headers) and paste its{" "}
                <code>https://</code> URL above — or use{" "}
                <strong>Download Tally XML</strong> on Tally Sync &amp; Purchase
                Orders for direct manual import into TallyPrime.
              </div>
            )}

          <div className="flex gap-3">
            <Button onClick={handleSave} disabled={saving}>
              {saving ? (
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
              ) : (
                <Save className="h-4 w-4 mr-2" />
              )}
              Save Configuration
            </Button>
            <Button
              variant="outline"
              onClick={handleTestConnection}
              disabled={testing}
            >
              {testing ? (
                <Loader2 className="h-4 w-4 animate-spin mr-2" />
              ) : (
                <Plug className="h-4 w-4 mr-2" />
              )}
              Test Connection
            </Button>
          </div>

          {/* Connection Status */}
          {connectionStatus !== "idle" && (
            <div
              className={`flex items-center gap-2 rounded-lg p-3 ${
                connectionStatus === "success"
                  ? "bg-green-50 text-green-700 dark:bg-green-950 dark:text-green-400"
                  : "bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-400"
              }`}
            >
              {connectionStatus === "success" ? (
                <CheckCircle className="h-5 w-5" />
              ) : (
                <XCircle className="h-5 w-5" />
              )}
              <span className="text-sm">{connectionMessage}</span>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Help Card */}
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Setup Guide</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm text-muted-foreground">
          <div className="flex items-start gap-2">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-100 text-blue-600 text-xs font-bold dark:bg-blue-950 dark:text-blue-400">
              1
            </span>
            <p>
              Open TallyPrime → Press <strong>F1 (Help)</strong> →{" "}
              <strong>Settings</strong> → <strong>Connectivity</strong> →{" "}
              <strong>Client/Server configuration</strong> and enable XML/HTTP
              port <strong>9000</strong>.
            </p>
          </div>
          <div className="flex items-start gap-2">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-100 text-blue-600 text-xs font-bold dark:bg-blue-950 dark:text-blue-400">
              2
            </span>
            <p>
              For HTTPS cloud deployments, expose localhost:9000 via an{" "}
              <strong>HTTPS tunnel + CORS proxy</strong> (e.g., Cloudflare
              Tunnel / Nginx) and enter the <code>https://</code> URL in Host,{" "}
              or use offline XML export.
            </p>
          </div>
          <div className="flex items-start gap-2">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-100 text-blue-600 text-xs font-bold dark:bg-blue-950 dark:text-blue-400">
              3
            </span>
            <p>
              Enter your exact <strong>Company Name</strong> (sent as{" "}
              <code>SVCURRENTCOMPANY</code> in every XML payload).
            </p>
          </div>
          <div className="flex items-start gap-2">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-100 text-blue-600 text-xs font-bold dark:bg-blue-950 dark:text-blue-400">
              4
            </span>
            <p>
              Click <strong>"Test Connection"</strong> to verify live sync, or
              export <code>.xml</code> files from <strong>Tally Sync</strong>{" "}
              for direct import in TallyPrime.
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
