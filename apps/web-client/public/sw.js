self.addEventListener("push", (event) => {
  const data = event.data ? event.data.json() : {};
  const title = data.title || "Katsapp";
  const body = data.preview || "You have a new message";
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag: data.conversationId || "katsapp-msg",
      data: { conversationId: data.conversationId || null }
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      if (clients.length > 0 && clients[0]) {
        return clients[0].focus();
      }
      return self.clients.openWindow("/");
    })
  );
});
