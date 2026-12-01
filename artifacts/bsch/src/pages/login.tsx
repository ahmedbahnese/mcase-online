import { useState } from "react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { useFounderLogin, getGetMeQueryKey } from "@workspace/api-client-react";
import { Activity, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toast, Toaster } from "sonner";

export default function Login() {
  const [password, setPassword] = useState("");
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();
  const login = useFounderLogin();
  const handleLogin = (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) return;

    login.mutate(
      { data: { password } },
      {
        onSuccess: async (data: any) => {
          // Refresh /api/auth/me BEFORE navigating: without this, App.tsx
          // reads the stale logged-out /me (staleTime 30s) and bounces
          // ProtectedRoute straight back to "/".
          await queryClient.invalidateQueries({ queryKey: getGetMeQueryKey() });
          setLocation(data?.isFounder ? "/dashboard" : (data?.startPage || "/dashboard"));
        },
        onError: () => {
          toast.error("كلمة المرور غير صحيحة");
        }
      }
    );
  };

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-background p-4 relative overflow-hidden">
      {/* Abstract background blobs */}
      <div className="absolute top-0 right-0 w-[500px] h-[500px] bg-primary/10 rounded-full blur-[100px] pointer-events-none -translate-y-1/2 translate-x-1/3" />
      <div className="absolute bottom-0 left-0 w-[600px] h-[600px] bg-primary/5 rounded-full blur-[120px] pointer-events-none translate-y-1/3 -translate-x-1/3" />

      <div className="text-center mb-8 relative z-10 flex flex-col items-center">
        <div className="bg-primary/20 p-4 rounded-2xl mb-4 border border-primary/30">
          <Activity className="h-12 w-12 text-primary" />
        </div>
        <h1 className="text-3xl font-bold text-foreground mb-2">
          مستشفى الأطفال التخصصي بالبحيرة
        </h1>
        <p className="text-muted-foreground text-lg">BSCH Medical Case Management</p>
      </div>

      <Card className="w-full max-w-md relative z-10 border-primary/20 shadow-2xl bg-card/60 backdrop-blur-xl">
        <CardHeader className="text-center space-y-2">
          <CardTitle className="text-2xl font-bold">تسجيل الدخول</CardTitle>
          <CardDescription>الدخول كمؤسس للنظام</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleLogin} className="space-y-6">
            <div className="space-y-2">
              <Label htmlFor="password">كلمة المرور</Label>
              <div className="relative">
                <Lock className="absolute right-3 top-3 h-4 w-4 text-muted-foreground" />
                <Input
                  id="password"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="pr-10 bg-background/50"
                  dir="ltr"
                />
              </div>
            </div>
            <Button 
              type="submit" 
              className="w-full" 
              size="lg"
              disabled={login.isPending || !password}
            >
              {login.isPending ? "جاري الدخول..." : "دخول"}
            </Button>
          </form>
        </CardContent>
      </Card>

      {/* Sonner toast — the login route renders outside <Layout>, where the
          app's only Toaster lives, so without this the wrong-password error
          toast has nowhere to render and the failure is silent. */}
      <Toaster
        position="bottom-left"
        richColors
        closeButton
        duration={4000}
        toastOptions={{ className: "text-sm" }}
      />
    </div>
  );
}
