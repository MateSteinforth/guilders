import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";

import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useDialog } from "@/hooks/useDialog";
import { clientEnv } from "@/lib/env";
import { queryKey as accountsQueryKey } from "@/lib/queries/useAccounts";
import { queryKey as transactionsQueryKey } from "@/lib/queries/useTransactions";

const TELLER_ORIGIN = "https://teller.io";

function isTellerConnectUrl(url: string) {
  try {
    return new URL(url).origin === TELLER_ORIGIN;
  } catch {
    return false;
  }
}

function prepareTellerUrl(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set("origin", window.origin);
  parsed.searchParams.set("loader_id", "load_" + Math.random().toString(32).substring(2));
  return parsed.toString();
}

export function ProviderDialog() {
  const { isOpen, data: providerData, close } = useDialog("provider");
  const queryClient = useQueryClient();
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const openedRef = useRef(false);
  const tellerCompletionInFlightRef = useRef(false);

  const iframeSrc = useMemo(() => {
    if (!providerData) return "";
    const isTeller =
      providerData.redirectType === "popup" && isTellerConnectUrl(providerData.redirectUri);
    return isTeller ? prepareTellerUrl(providerData.redirectUri) : providerData.redirectUri;
  }, [providerData]);

  useEffect(() => {
    if (!providerData) {
      openedRef.current = false;
      tellerCompletionInFlightRef.current = false;
      return;
    }

    const successDescription = `You have successfully ${
      providerData.operation === "connect" ? "connected" : "fixed the connection"
    } to the institution!`;
    const errorDescription = `There was an error ${
      providerData.operation === "connect" ? "connecting" : "fixing the connection"
    } to the institution.`;

    if (providerData.redirectType === "redirect" && !openedRef.current) {
      openedRef.current = true;
      window.open(providerData.redirectUri, "_blank");
    }

    const isTeller =
      providerData.redirectType === "popup" && isTellerConnectUrl(providerData.redirectUri);

    const handleMessageEvent = async (e: MessageEvent) => {
      if (isTeller && e.origin === TELLER_ORIGIN) {
        if (e.source !== iframeRef.current?.contentWindow) return;

        let data: unknown;
        try {
          data = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
        } catch {
          return;
        }
        if (!data || typeof data !== "object") return;

        const event = data as {
          namespace?: unknown;
          event?: unknown;
          data?: {
            accessToken?: unknown;
            enrollment?: { id?: unknown };
          };
        };
        if (event.namespace !== "teller-connect") return;

        if (event.event === "exit") {
          close();
          return;
        }

        if (event.event !== "success" || tellerCompletionInFlightRef.current) return;

        const accessToken = event.data?.accessToken;
        const enrollmentId = event.data?.enrollment?.id;
        const state = providerData.authorizationState;
        if (
          typeof accessToken !== "string" ||
          !accessToken ||
          typeof enrollmentId !== "string" ||
          !enrollmentId ||
          !state
        ) {
          close();
          toast.error("Error", { description: errorDescription });
          return;
        }

        tellerCompletionInFlightRef.current = true;
        try {
          const completionUrl = new URL("/api/connections/teller/complete", clientEnv.VITE_API_URL);
          const response = await fetch(completionUrl, {
            method: "POST",
            credentials: "include",
            referrerPolicy: "no-referrer",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              access_token: accessToken,
              enrollment_id: enrollmentId,
              state,
            }),
          });
          if (!response.ok) throw new Error("Teller completion failed");

          close();
          toast.success("Success", { description: successDescription });
          queryClient.invalidateQueries({ queryKey: accountsQueryKey });
          queryClient.invalidateQueries({ queryKey: transactionsQueryKey });
        } catch {
          close();
          toast.error("Error", { description: errorDescription });
        }
        return;
      }

      if (e.origin === "https://app.snaptrade.com") {
        if (e.data) {
          const snaptradeEventData = e.data;
          if (snaptradeEventData.status === "SUCCESS") {
            close();
            toast.success("Success", {
              description: successDescription,
            });
          }
          if (snaptradeEventData.status === "ERROR") {
            toast.error("Error", {
              description: errorDescription,
            });
            close();
          }
          if (
            snaptradeEventData === "CLOSED" ||
            snaptradeEventData === "CLOSE_MODAL" ||
            snaptradeEventData === "ABANDONED"
          ) {
            close();
          }
        }
      } else {
        const allowedOrigins = [clientEnv.VITE_API_URL, clientEnv.VITE_NGROK_URL]
          .filter((url): url is string => Boolean(url))
          .map((url) => new URL(url).origin);

        if (!allowedOrigins.includes(e.origin)) return;
        const stage =
          e.data && typeof e.data === "object" ? (e.data as { stage?: unknown }).stage : undefined;
        if (!stage) return;

        close();
        if (stage === "success") {
          toast.success("Success", {
            description: successDescription,
          });

          queryClient.invalidateQueries({ queryKey: accountsQueryKey });
          queryClient.invalidateQueries({ queryKey: transactionsQueryKey });
        } else if (stage === "error") {
          toast.error("Error", {
            description: errorDescription,
          });
        }
      }
    };

    window.addEventListener("message", handleMessageEvent, false);
    return () => window.removeEventListener("message", handleMessageEvent, false);
  }, [close, providerData, queryClient]);

  if (!isOpen || !providerData) return null;

  return (
    <Dialog open={isOpen} onOpenChange={close}>
      <DialogTitle className="hidden">Provider Dialog</DialogTitle>
      <DialogContent showCloseIcon={false} className="h-[70vh] p-0 sm:max-w-[500px]">
        <DialogDescription className="hidden">Provider Connection Dialog</DialogDescription>
        {providerData.redirectType === "popup" ? (
          <iframe
            ref={iframeRef}
            src={iframeSrc}
            title="Provider Connection Dialog"
            className="h-full w-full rounded-lg border-none"
            allow="clipboard-read *; clipboard-write *"
            referrerPolicy="no-referrer"
            sandbox="allow-forms allow-scripts allow-popups allow-popups-to-escape-sandbox allow-same-origin"
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center space-y-4 p-6 text-center">
            <h3 className="text-lg font-semibold">Please Complete Authorization</h3>
            <p className="text-muted-foreground">
              We've opened a new tab where you can complete the connection process. Please return to
              this window once you're done. Feel free to close this popup once you're done.
            </p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
