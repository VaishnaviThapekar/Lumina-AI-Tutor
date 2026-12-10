import { AuthOptions } from 'next-auth';
import GoogleProvider from 'next-auth/providers/google';
import GitHubProvider from 'next-auth/providers/github';

export const authOptions: AuthOptions = {
  providers: [
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID || '',
      clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    }),
    GitHubProvider({
      clientId: process.env.GITHUB_CLIENT_ID || '',
      clientSecret: process.env.GITHUB_CLIENT_SECRET || '',
    }),
  ],
  pages: {
    signIn: '/login',
    error: '/login',
  },
  callbacks: {
    async signIn({ user, account, profile }) {
      return true;
    },
    async redirect({ url, baseUrl }) {
      if (url.startsWith(baseUrl)) {
        return `${baseUrl}/dashboard`;
      }
      return baseUrl + '/dashboard';
    },
    async session({ session, token }) {
      if (session.user) {
        (session.user as any).id = token.sub as string;
        if (token.name) session.user.name = token.name as string;
        if (token.email) session.user.email = token.email as string;
        (session as any).provider = token.provider;
        (session as any).providerToken = token.providerToken;
      }
      return session;
    },
    async jwt({ token, user, account }) {
      if (account) {
        token.provider = account.provider;
        token.providerToken = account.id_token || account.access_token || '';
        token.refreshToken = account.refresh_token;
        token.expiresAt = account.expires_at;
      }
      if (user) {
        token.id = user.id;
        token.name = user.name;
        token.email = user.email;
        if ((user as any).image) {
          token.picture = (user as any).image;
        }
      }
      // Refresh Google id_token/access_token if expired and refresh_token is available
      if (
        token.provider === 'google' &&
        token.refreshToken &&
        typeof token.expiresAt === 'number' &&
        Date.now() / 1000 > token.expiresAt - 60 &&
        process.env.GOOGLE_CLIENT_ID &&
        process.env.GOOGLE_CLIENT_SECRET
      ) {
        try {
          const res = await fetch('https://oauth2.googleapis.com/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              client_id: process.env.GOOGLE_CLIENT_ID,
              client_secret: process.env.GOOGLE_CLIENT_SECRET,
              grant_type: 'refresh_token',
              refresh_token: token.refreshToken as string,
            }),
          });
          const refreshed = await res.json();
          if (res.ok) {
            token.providerToken = refreshed.id_token || refreshed.access_token || token.providerToken;
            if (refreshed.expires_in) {
              token.expiresAt = Math.floor(Date.now() / 1000) + refreshed.expires_in;
            }
            if (refreshed.refresh_token) {
              token.refreshToken = refreshed.refresh_token;
            }
          }
        } catch (err) {
          console.warn('[NextAuth] Failed to refresh Google token:', err);
        }
      }
      return token;
    },
  },
  session: {
    strategy: 'jwt',
    maxAge: 7 * 24 * 60 * 60, // 7 days
  },
  secret: process.env.NEXTAUTH_SECRET,
};
