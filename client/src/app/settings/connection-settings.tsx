import { Link } from "react-router-dom";
import { useAtom } from "jotai";
import { motion } from "motion/react";
import {
  Server,
  Check,
  ExternalLink,
  HardDrive,
  User,
  Shield,
} from "lucide-react";
import { useCurrentUser } from "@/lib/hooks/use-current-user";
import { serverConnectionAtom } from "@/lib/store/auth";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export function ConnectionSettings() {
  const { isAdmin } = useCurrentUser();
  const [connection] = useAtom(serverConnectionAtom);
  return (
    <>
      {/* Server Connection */}
      <motion.div
        id="settings-connection"
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.1 }}
        className="scroll-mt-32"
      >
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Server className="w-5 h-5" />
              Server Connection
            </CardTitle>
            <CardDescription>
              Your Ferrotune server connection details
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center gap-3 p-3 rounded-lg bg-muted/50">
              <div className="w-10 h-10 rounded-full bg-green-500/20 flex items-center justify-center">
                <Check className="w-5 h-5 text-green-500" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-medium">Connected</p>
                <p className="text-sm text-muted-foreground truncate">
                  {connection?.serverUrl}
                </p>
              </div>
              <Button variant="outline" size="sm" asChild>
                <a
                  href={connection?.serverUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <ExternalLink className="w-4 h-4" />
                </a>
              </Button>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="p-3 rounded-lg bg-muted/30">
                <div className="flex items-center gap-2 text-muted-foreground mb-1">
                  <User className="w-4 h-4" />
                  <span className="text-xs uppercase tracking-wider">
                    Username
                  </span>
                </div>
                <p className="font-medium">{connection?.username}</p>
              </div>
              <div className="p-3 rounded-lg bg-muted/30">
                <div className="flex items-center gap-2 text-muted-foreground mb-1">
                  <HardDrive className="w-4 h-4" />
                  <span className="text-xs uppercase tracking-wider">
                    Auth Type
                  </span>
                </div>
                <p className="font-medium">Session</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </motion.div>

      {/* Administration (admin only) */}
      {isAdmin && (
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.12 }}
        >
          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Shield className="w-5 h-5" />
                  Server Administration
                </CardTitle>
                <CardDescription>
                  Manage users, libraries, and server settings
                </CardDescription>
              </div>
              <Button
                size="sm"
                className="gap-2 bg-primary hover:bg-primary/80"
                asChild
              >
                <Link to="/admin">
                  <Shield className="w-4 h-4" />
                  Administration
                </Link>
              </Button>
            </CardHeader>
          </Card>
        </motion.div>
      )}
    </>
  );
}
