import { motion } from "motion/react";
import { type ReactNode } from "react";
import { Separator } from "@/components/ui/separator";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { buildInfo, formatBuildDate } from "@/lib/build-info";

type AboutInfoRowProps = {
  label: string;
  children: ReactNode;
};

function AboutInfoRow({ label, children }: AboutInfoRowProps) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 break-all text-right font-medium">
        {children}
      </span>
    </div>
  );
}

export function AboutSettings() {
  const formattedBuildDate = formatBuildDate(buildInfo.buildDate);
  return (
    <motion.div
      id="settings-about"
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: 0.35 }}
      className="scroll-mt-32"
    >
      <Card>
        <CardHeader>
          <CardTitle>About Ferrotune</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <AboutInfoRow label="App Version">{buildInfo.version}</AboutInfoRow>
          <AboutInfoRow label="Build Date">{formattedBuildDate}</AboutInfoRow>
          <AboutInfoRow label="Git Commit">
            <span className="font-mono text-sm">{buildInfo.gitCommit}</span>
          </AboutInfoRow>
          <AboutInfoRow label="API">Ferrotune JSON</AboutInfoRow>
          <Separator />
          <p className="text-sm text-muted-foreground">
            Ferrotune is a modern music player for your personal music library.
            Built with Vite and powered by the Ferrotune API.
          </p>
        </CardContent>
      </Card>
    </motion.div>
  );
}
