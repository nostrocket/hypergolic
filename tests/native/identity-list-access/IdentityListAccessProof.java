import java.util.*;
import org.nostrocket.hypergolic.host.IdentityListAccessRegistry;
public final class IdentityListAccessProof {
  static int checks;
  static void check(boolean value){if(!value)throw new AssertionError("check "+checks);checks++;}
  static IdentityListAccessRegistry.Owner owner(String app){return new IdentityListAccessRegistry.Owner("1".repeat(64),"2".repeat(64),app);}
  static IdentityListAccessRegistry.Owner message(IdentityListAccessRegistry.Owner app,String version,String card){return new IdentityListAccessRegistry.Owner(app.user,app.publisher,app.appId,"relay-direct",version.repeat(64),card);}
  static void rejects(Runnable action){try{action.run();throw new AssertionError("accepted invalid input");}catch(IllegalArgumentException expected){checks++;}}
  public static void main(String[] args)throws Exception{
    IdentityListAccessRegistry policy=new IdentityListAccessRegistry();var a=owner("A");var b=owner("B");long pending=policy.capture();
    check(!policy.permits(a,pending));policy.replace(List.of(a));check(policy.permits(a,pending));check(!policy.permits(b,pending));
    policy.replace(List.of(a,b));check(policy.permits(a,pending));check(policy.permits(b,pending));
    var foreignUser=new IdentityListAccessRegistry.Owner("3".repeat(64),a.publisher,a.appId);var foreignPublisher=new IdentityListAccessRegistry.Owner(a.user,"3".repeat(64),a.appId);
    check(!policy.permits(foreignUser,pending));check(!policy.permits(foreignPublisher,pending));check(!policy.permits(owner("A\u0000B"),pending));
    policy.replace(List.of(b));check(!policy.permits(a,pending));check(!policy.permits(b,pending));
    policy.replace(List.of(a,b));check(!policy.permits(a,pending));long fresh=policy.capture();check(policy.permits(a,fresh));check(policy.permits(b,fresh));
    rejects(()->policy.replace(List.of(a,a)));check(!policy.permits(a,fresh));policy.replace(List.of(a));check(!policy.permits(a,fresh));
    long latest=policy.capture();check(policy.permits(a,latest));policy.clear();check(!policy.permits(a,latest));
    rejects(()->owner(""));rejects(()->owner("雪".repeat(342)));check(owner("雪".repeat(341)).appId.length()==341);
    rejects(()->new IdentityListAccessRegistry.Owner("A".repeat(64),a.publisher,"app"));rejects(()->owner("\ud800"));
    List<IdentityListAccessRegistry.Owner> excess=new ArrayList<>();for(int i=0;i<65;i++)excess.add(owner("app-"+i));rejects(()->policy.replace(excess));
    policy.replace(List.of(a));long raced=policy.capture();Thread removal=new Thread(policy::clear);removal.start();removal.join();check(!policy.permits(a,raced));
    rejects(() -> new IdentityListAccessRegistry.Owner(a.user, a.publisher, a.appId, "private-bookmarks", null, null));
    var direct = message(a,"3","one");
    var remembered = message(a,"3",null);
    long directPending = policy.capture();
    policy.replace(List.of(a)); check(!policy.permits(direct,directPending));
    policy.replace(List.of(a,direct)); check(policy.permits(direct,directPending));
    policy.replace(List.of(a,remembered)); check(policy.permits(direct,directPending));
    policy.replace(List.of(a)); check(!policy.permits(direct,directPending));
    policy.replace(List.of(a,direct)); check(!policy.permits(direct,directPending)); check(policy.permits(direct,policy.capture()));
    // A remembered version covers every card of that version. A temporary one covers only its card.
    policy.replace(List.of(a,remembered)); long version = policy.capture();
    check(policy.permits(direct,version)); check(policy.permits(message(a,"3","two"),version)); check(!policy.permits(message(a,"4","one"),version));
    policy.replace(List.of(a,direct)); long temporary = policy.capture();
    check(policy.permits(direct,temporary)); check(!policy.permits(message(a,"3","two"),temporary)); check(!policy.permits(message(a,"4","one"),temporary));
    // Ending temporary access leaves other napplets' queued replies alone.
    policy.replace(List.of(a)); check(!policy.permits(direct,temporary)); check(policy.permits(a,temporary));
    for (String[] bad : new String[][]{{"relay-direct",null,null},{"relay-direct","3",null},{"zaps","3".repeat(64),null},{null,"3".repeat(64),null},{null,null,"one"},{"relay-direct","3".repeat(64),"not a card"}})
      rejects(() -> new IdentityListAccessRegistry.Owner(a.user,a.publisher,a.appId,bad[0],bad[1],bad[2]));
    System.out.println("PASS native identity-list Java "+checks+" checks");
  }
}
